import { readFileSync } from "node:fs";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { authCheck } from "./auth.js";
import { knownSecrets, maskSecrets, maskSecretsTail, redactArgs } from "./redact.js";
import { formatJson, formatText, summarize } from "./report.js";
import { diagnose } from "./runner.js";
import { parseSmokeSpec } from "./smoke.js";
import { short } from "./text.js";
import { type Finding, type Report, UsageError } from "./types.js";
import { VERSIO } from "./versio.js";

export const EXIT_OK = 0;
export const EXIT_FINDINGS = 1;
export const EXIT_USAGE = 2;
export const EXIT_INTERNAL = 3;

/** Noden ajastimen yläraja (2^31 - 1 ms, noin 24,8 vrk). Suurempi arvo muuttuisi hiljaa 1 millisekunniksi. */
export const MAX_TIMEOUT_MS = 2_147_483_647;

export interface CliIo {
  stdout: (s: string) => void;
  stderr: (s: string) => void;
  env: Record<string, string | undefined>;
  readFile: (path: string) => string;
}

export const USAGE = `mcp-doctor - MCP-palvelimen terveystarkastus

Käyttö:
  mcp-doctor [valinnat] -- <komento> [argumentit...]     stdio-palvelin
  mcp-doctor [valinnat] --url <http(s)-osoite>           HTTP-palvelin (Streamable HTTP)

Valinnat:
  --smoke <tiedosto>     savuajo: kutsuu vain tiedostossa nimetyt työkalut
  --json                 tulosta raportti JSONina
  --strict               varoituksetkin kaatavat ajon (exit 1)
  --timeout-ms <luku>    yksittäisen pyynnön aikakatkaisu, oletus 10000
  --max-tokens <luku>    tokenimittarin raja: työkalumäärittelyjen arvioitu yhteiskoko ei saa ylittää tätä (ylitys on virhe)
  --total-timeout-ms <luku>
                         kättelyn, listauksen ja savuajon yhteinen aikaraja (ei koske --auth-tarkistusta), oletus ei rajaa
  --env <NIMI>           välitä ympäristömuuttuja stdio-palvelimelle (toistettava)
  --bearer-env <NIMI>    lue HTTP-palvelimen Bearer-token tästä ympäristömuuttujasta
  --auth                 HTTP-palvelimen OAuth-tarkistus: 401 ja WWW-Authenticate, resurssin ja valtuutuspalvelimen
                         metatiedot, PKCE S256, refresh_token (kirjautumattomat pyynnöt, myös valtuutuspalvelimelle)
  --version              tulosta versio
  --help                 tämä ohje

Poistumiskoodit: 0 kunnossa, 1 löydöksiä (virhe, tai varoitus --strict-tilassa), 2 käyttö- tai tiedostovirhe, 3 odottamaton sisäinen virhe.
`;

interface Args {
  command: string[];
  flags: Map<string, string[]>;
  bools: Set<string>;
}

const BOOL_FLAGS = new Set(["json", "strict", "help", "version", "auth"]);
const VALUE_FLAGS = new Set(["smoke", "timeout-ms", "env", "bearer-env", "url", "max-tokens", "total-timeout-ms"]);

function parseArgs(argv: string[]): Args {
  const flags = new Map<string, string[]>();
  const bools = new Set<string>();
  let command: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") {
      command = argv.slice(i + 1);
      break;
    }
    if (!a.startsWith("--")) throw new UsageError(`Odottamaton argumentti '${a}' (palvelimen komento tulee '--'-merkin jälkeen)`);
    const name = a.slice(2);
    if (BOOL_FLAGS.has(name)) bools.add(name);
    else if (VALUE_FLAGS.has(name)) {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) throw new UsageError(`Valinta --${name} tarvitsee arvon`);
      flags.set(name, [...(flags.get(name) ?? []), v]);
    } else throw new UsageError(`Tuntematon valinta --${name}`);
  }
  return { command, flags, bools };
}

function one(args: Args, name: string): string | undefined {
  const v = args.flags.get(name);
  if (!v) return undefined;
  if (v.length > 1) throw new UsageError(`Valinta --${name} saa esiintyä vain kerran`);
  return v[0];
}

/** Ajaa komentorivin ja palauttaa poistumiskoodin. Ei kutsu process.exit-funktiota. */
export async function main(argv: string[], io: CliIo): Promise<number> {
  try {
    // Vain '--'-merkkiä edeltävät argumentit ovat meidän: palvelimen oma '--help' ei saa laukaista ohjetta.
    const ennenErotinta = argv.includes("--") ? argv.slice(0, argv.indexOf("--")) : argv;
    if (ennenErotinta.includes("--version")) {
      io.stdout(`${VERSIO}\n`);
      return EXIT_OK;
    }
    if (ennenErotinta.includes("--help")) {
      io.stdout(USAGE);
      return EXIT_OK;
    }
    if (argv.length === 0) {
      io.stderr(USAGE);
      return EXIT_USAGE;
    }
    const args = parseArgs(argv);
    const url = one(args, "url");
    if (url !== undefined && args.command.length > 0) throw new UsageError("Anna joko --url tai komento '--'-merkin jälkeen, ei molempia");
    if (url === undefined && args.command.length === 0) throw new UsageError("Anna palvelin: --url <osoite> tai komento '--'-merkin jälkeen");
    const timeoutRaw = one(args, "timeout-ms");
    const timeoutMs = timeoutRaw === undefined ? 10000 : Number(timeoutRaw);
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_TIMEOUT_MS) throw new UsageError(`--timeout-ms täytyy olla kokonaisluku väliltä 1–${MAX_TIMEOUT_MS}`);
    const maxTokensRaw = one(args, "max-tokens");
    const maxTokens = maxTokensRaw === undefined ? undefined : Number(maxTokensRaw);
    if (maxTokens !== undefined && (!Number.isInteger(maxTokens) || maxTokens < 1)) throw new UsageError("--max-tokens täytyy olla positiivinen kokonaisluku");
    const totalRaw = one(args, "total-timeout-ms");
    const totalTimeoutMs = totalRaw === undefined ? undefined : Number(totalRaw);
    if (totalTimeoutMs !== undefined && (!Number.isInteger(totalTimeoutMs) || totalTimeoutMs < 1)) throw new UsageError("--total-timeout-ms täytyy olla positiivinen kokonaisluku");

    const smokePath = one(args, "smoke");
    let smoke;
    if (smokePath !== undefined) {
      let text: string;
      try {
        text = io.readFile(smokePath);
      } catch {
        throw new UsageError(`Savuajotiedostoa '${smokePath}' ei voi lukea`);
      }
      smoke = parseSmokeSpec(text);
    }

    if (args.bools.has("auth") && url === undefined) throw new UsageError("--auth koskee vain --url-palvelinta");

    let transport: Transport;
    let target: string;
    let stderrTail: (() => string) | undefined;
    let secrets: string[] = [];
    if (url !== undefined) {
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        // '@' voi tarkoittaa tunnuksia (https://user:pass@...): osoitetta ei silloin toisteta virheilmoituksessa.
        // Kyselyosa ja fragmentti (?api_key=..., #token=...) jätetään pois samasta syystä, samoin &- tai ;-merkistä
        // alkava loppu, koska kirjoitusvirheellisessä osoitteessa kysely voi alkaa ilman ?-merkkiä (/mcp&api_key=...).
        throw new UsageError(url.includes("@") ? "Virheellinen osoite (--url)" : `Virheellinen osoite '${url.split(/[?#&;]/)[0]}'`);
      }
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new UsageError("--url: vain http ja https sallitaan");
      // fetch ei hyväksy tunnuksia osoitteessa, ja sen virheilmoitus sisältää koko osoitteen salasanoineen,
      // joten ajo kaatuisi aina ja tunnukset päätyisivät raporttiin ja CI-lokiin. Pysäytetään ennen yhteyttä.
      if (parsed.username || parsed.password) {
        throw new UsageError("--url: osoitteessa ei voi olla käyttäjätunnusta tai salasanaa (https://tunnus:salasana@...); anna token --bearer-env-valinnalla");
      }
      // Kyselyparametrien arvot (esim. ?api_key=...) käsitellään tunnettuina salaisuuksina: jos palvelin tai
      // virheilmoitus kaikuttaa ne, ne peitetään raportista samoin kuin --bearer-env-token.
      // Kirjoitusvirhe …/mcp&api_key=… (kysely ilman ?-merkkiä) jäsentyy kelvolliseksi osoitteeksi, jolloin avain
      // on polussa ja päätyisi raportin kohderiville sellaisenaan. Loppuosan arvot peitetään kuten kyselyarvot.
      const polku = pathTailForms(parsed);
      if (polku.values.length > 0) {
        io.stderr("Varoitus: --url-osoitteen polussa on &-, ;- tai koodattu erotinmerkki (%26, %3B, %3F, myös kahdesti koodattuna %2526). Jos tarkoitit kyselyparametria, käytä ?-merkkiä (…/mcp?api_key=…). Merkin jälkeinen osa peitetään tulosteista.\n");
      }
      const queryValues = [...queryValueForms(parsed), ...polku.values];
      if (args.flags.has("env")) throw new UsageError("--env koskee vain stdio-palvelinta");
      const bearerEnv = one(args, "bearer-env");
      let requestInit: RequestInit | undefined;
      if (bearerEnv !== undefined) {
        const token = io.env[bearerEnv];
        if (!token) throw new UsageError(`Ympäristömuuttuja ${bearerEnv} on tyhjä tai puuttuu`);
        requestInit = { headers: { Authorization: `Bearer ${token}` } };
        secrets = knownSecrets([token, ...queryValues]);
        if (parsed.protocol === "http:" && !["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname)) {
          io.stderr(`Varoitus: Bearer-token lähetetään salaamattomana (http) osoitteeseen ${parsed.hostname}. Käytä https:ää.\n`);
        }
      }
      if (bearerEnv === undefined) secrets = knownSecrets(queryValues);
      transport = new StreamableHTTPClientTransport(parsed, requestInit ? { requestInit } : undefined);
      target = `${parsed.origin}${polku.pathname}`; // ei kyselyparametreja, polun &/;-loppua eikä tunnuksia tulosteisiin
    } else {
      if (args.flags.has("bearer-env")) throw new UsageError("--bearer-env koskee vain --url-palvelinta");
      const env: Record<string, string> = {};
      for (const name of args.flags.get("env") ?? []) {
        const v = io.env[name];
        if (v === undefined) throw new UsageError(`Ympäristömuuttujaa ${name} ei ole asetettu`);
        env[name] = v;
      }
      secrets = knownSecrets(Object.values(env));
      const pisin = secrets.reduce((n, s) => Math.max(n, s.length), 0);
      const [command, ...rest] = args.command;
      const stdio = new StdioClientTransport({ command, args: rest, env: { ...getSafeEnv(io.env), ...env }, stderr: "pipe" });
      let tail = "";
      stdio.stderr?.on("data", (d: Buffer | string) => {
        // Varalla salaisuuden mitta: katkaisukohtaan osunut arvo peittyy kokonaan, kun lopusta otetaan 1000 merkkiä.
        tail = (tail + d.toString()).slice(-(1000 + pisin));
      });
      stderrTail = () => maskSecretsTail(tail, secrets).slice(-1000);
      transport = stdio;
      target = redactArgs(args.command).join(" "); // salaiselta näyttävät argumentit peitetään tulosteista
    }

    const strict = args.bools.has("strict");
    const authFindings = args.bools.has("auth") && url !== undefined ? await authCheck(url, (u, init) => fetch(u, init), timeoutMs) : [];
    let report = await diagnose({ transport, target, smoke, timeoutMs, totalTimeoutMs, strict, maxTokens, stderrTail, secrets });
    if (authFindings.length > 0) {
      // Kun palvelin vaati kirjautumisen (401) eikä tokenia annettu, kirjautumaton yhteys epäonnistuu odotetusti.
      // Se ei ole vika, joten CONNECT_FAILED muutetaan tiedoksi (muuten jokainen OAuth-palvelin näyttäisi rikkinäiseltä).
      const loginRequired = !args.flags.has("bearer-env") && !authFindings.some((x) => x.id === "AUTH_NOT_REQUIRED" || x.id === "AUTH_FORBIDDEN" || x.id === "AUTH_CHECK_FAILED");
      const rest = loginRequired
        ? report.findings.map((x): Finding => (x.id === "CONNECT_FAILED"
          ? { id: "AUTH_LOGIN_REQUIRED", severity: "info", message: "palvelin vaatii kirjautumisen: varsinaista tarkastusta ei voi ajaa ilman tokenia (--bearer-env)" }
          : x))
        : report.findings;
      const findings = [...authFindings, ...rest];
      const summary = summarize(findings);
      report = { ...report, findings, summary, ok: summary.errors === 0 && (!strict || summary.warnings === 0) };
    }
    report = maskReport(report, secrets);
    io.stdout(args.bools.has("json") ? formatJson(report) : formatText(report));
    return report.ok ? EXIT_OK : EXIT_FINDINGS;
  } catch (err) {
    if (err instanceof UsageError) {
      io.stderr(`Virhe: ${err.message}\n\n${USAGE}`);
      return EXIT_USAGE;
    }
    io.stderr(`Odottamaton virhe: ${short(err instanceof Error ? err.message : String(err))}\n`);
    return EXIT_INTERNAL;
  }
}

/** Viimeinen varmistus: tunnetut salaisuudet pois myös palvelimen nimestä, työkalujen nimistä ja kohteesta. */
function maskReport(r: Report, secrets: readonly string[]): Report {
  if (secrets.length === 0) return r;
  const m = (s: string) => maskSecrets(s, secrets);
  return {
    ...r,
    target: m(r.target),
    server: r.server ? { name: m(r.server.name), version: m(r.server.version) } : null,
    findings: r.findings.map((x) => ({ ...x, message: m(x.message), ...(x.tool !== undefined ? { tool: m(x.tool) } : {}) })),
    smoke: r.smoke.map((x) => ({ ...x, tool: m(x.tool) })),
    ...(r.tokens ? { tokens: { ...r.tokens, perTool: r.tokens.perTool.map((x) => ({ ...x, tool: m(x.tool) })) } } : {}),
  };
}

/**
 * Kyselyparametrien arvot kaikissa muodoissa, joissa palvelin voi kaikuttaa ne: purettuna (searchParams),
 * sellaisenaan kuin ne lähtivät pyynnössä (%2B, %3D, +) ja uudelleen koodattuna (encodeURIComponent,
 * välilyönti +-merkkinä, heksat pienillä kirjaimilla). Pelkkä purettu muoto jättäisi esim. arvon
 * "a%2Bb" näkyviin, jos palvelin toistaa pyynnön polun.
 */
export function queryValueForms(u: URL): string[] {
  const out: string[] = [];
  for (const part of u.search.replace(/^\?/, "").split("&")) {
    const i = part.indexOf("=");
    // Osa ilman =-merkkiä (?avain123...) on itse arvo: osa palveluista ottaa avaimen näin.
    if (part !== "") out.push(i >= 0 ? part.slice(i + 1) : part);
    // Pelkkä =-täyte (?avainABC==) on base64-avaimen loppu: koko osa on arvo, ei nimi + "=".
    if (i >= 0 && /^=+$/.test(part.slice(i + 1))) out.push(part);
    // Palvelin voi purkaa raa'an arvon decodeURIComponentilla, joka jättää +-merkin plussaksi (ei välilyönniksi),
    // ja koodata sen uudelleen: kirjaimellinen + toistuu silloin muodossa %2B (base64-avaimissa + on yleinen).
    // Jos =-merkin jälkeen on vain tyhjää tai =-täytettä (?avain+ABC== tai ?avain+ABC=), koko osa on arvo.
    const raaka = i >= 0 && !/^=*$/.test(part.slice(i + 1)) ? part.slice(i + 1) : part;
    if (raaka.includes("+")) {
      const purettu = pura(raaka);
      if (purettu !== undefined) out.push(...encodedForms(purettu));
    }
  }
  for (const [k, v] of u.searchParams) {
    // Ilman =-merkkiä annettu osa näkyy searchParamsissa avaimena, jonka arvo on tyhjä,
    // ja base64-täytteinen osa avaimena, jonka arvo on pelkkiä =-merkkejä.
    const arvot = v === "" ? [k] : /^=+$/.test(v) ? [k + "=" + v, k] : [v];
    for (const x of arvot) out.push(...encodedForms(x));
  }
  // Base64-täytteinen arvo (avain==) voi toistua ilman täytettä, jos palvelin normalisoi sen: lisätään
  // myös täytteetön muoto. Alle 8 merkin tulokset karsii knownSecrets kuten muutkin.
  for (const x of [...out]) {
    const ilman = x.replace(/(?:=|%3[Dd])+$/, "");
    if (ilman !== x && ilman !== "") out.push(ilman);
  }
  return out;
}

/**
 * Polun &- tai ;-merkistä tai sen koodatusta muodosta (%26, %3B, myös %3F) alkava loppu (kirjoitusvirhe
 * …/mcp&api_key=…, …/mcp;token=… tai valmiiksi koodattu …/mcp%26api_key%3D…): palauttaa polun ennen
 * merkkiä tulosteisiin ja loppuosan arvot kaikissa muodoissa, joissa kyselyarvotkin peitetään. Ilman merkkiä
 * polku palautetaan sellaisenaan eikä arvoja ole.
 */
export function pathTailForms(u: URL): { pathname: string; values: string[] } {
  // Myös koodattu erotin (%26 = &, %3B = ;, %3F = ?): valmiiksi koodatussa linkissä (…/mcp%26api_key%3D…)
  // URL-jäsennin jättää merkit polkuun koodattuina, ja avain näkyi kohderivillä (faktantarkastus 30.12.2026, osa 64).
  // Myös kahdesti (tai useammin) koodattu erotin (%2526 = %26 = &): linkki, joka on koodattu uudelleen
  // esim. lomakkeen tai uudelleenohjauksen läpi, näytti avaimen kohderivillä (rajaus 31.12.2026, osa 65).
  const m = /[&;]|%(?:25)*(?:26|3[BbFf])/.exec(u.pathname);
  if (m === null) return { pathname: u.pathname, values: [] };
  const raaka = u.pathname.slice(m.index + m[0].length);
  const values = queryValueForms(new URL(`http://x.invalid/?${raaka.replace(/;/g, "&")}`));
  // Koodatussa loppuosassa myös = ja erottimet ovat koodattuja (api_key%3Davain%26b%3D1): arvot puretusta muodosta.
  // Puretaan toistuvasti (enintään 4 kertaa), jotta myös kahdesti koodattu api_key%253Davain antaa arvon avain.
  let edellinen = raaka;
  for (let i = 0; i < 4; i++) {
    const purettu = pura(edellinen);
    if (purettu === undefined || purettu === edellinen) break;
    const kysely = purettu.replace(/[;?]/g, "&").replace(/#/g, "%23");
    values.push(...queryValueForms(new URL(`http://x.invalid/?${kysely}`)));
    edellinen = purettu;
  }
  // Avaimen perään tarttunut /-loppu (…/mcp%26api_key=avain/): --auth-tarkistuksen well-known-osoite poistaa
  // loppukauttaviivan, jolloin avain toistui ilman sitä eikä peitto täsmännyt (faktantarkastus 31.12.2026, osa 65).
  // Lisätään arvo ilman loppukauttaviivoja ja jokainen /-osa; alle 8 merkin osat karsii knownSecrets.
  for (const x of [...values]) {
    if (!x.includes("/")) continue;
    const osat = [x.replace(/\/+$/, ""), ...x.split("/")].filter((o) => o !== "" && o !== x);
    for (const o of osat) values.push(...encodedForms(o));
  }
  return { pathname: u.pathname.slice(0, m.index), values };
}

/** decodeURIComponent, joka palauttaa undefined virheellisestä %-koodauksesta kaatumatta. */
function pura(s: string): string | undefined {
  try {
    return decodeURIComponent(s);
  } catch {
    return undefined;
  }
}

/**
 * Arvon muodot, joissa palvelin voi sen toistaa: purettu, encodeURIComponent (myös välilyönti +-merkkinä ja
 * pienet heksat), RFC 3986 -tiukka koodaus (!'()* koodattuina, kuten moni palvelinkirjasto tekee),
 * lomakekoodaus (välilyönti +-merkkinä tiukan koodauksen päällä kuten Pythonin quote_plus, ja
 * URLSearchParams, joka koodaa myös ~-merkin) sekä JSON-merkkijonon sisältö (lainausmerkki ja kenoviiva
 * kenoviivalla), jos palvelin toistaa arvon JSONina.
 */
function encodedForms(v: string): string[] {
  const enc = encodeURIComponent(v);
  const tiukka = enc.replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  const lomake = new URLSearchParams([["", v]]).toString().slice(1);
  const pienet = (s: string) => s.replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase());
  const plus = (s: string) => s.replace(/%20/g, "+");
  const muodot = [enc, plus(enc), tiukka, plus(tiukka), lomake];
  return [v, ...muodot, ...muodot.map(pienet), JSON.stringify(v).slice(1, -1)];
}

/** Vain PATH ja perusmuuttujat: tarkastettava palvelin ei näe muuta ympäristöä kuin --env:llä nimetyn. */
function getSafeEnv(env: Record<string, string | undefined>): Record<string, string> {
  const keep = process.platform === "win32"
    ? ["PATH", "PATHEXT", "SYSTEMROOT", "COMSPEC", "TEMP", "TMP", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "HOMEDRIVE", "HOMEPATH"]
    : ["PATH", "HOME", "LANG", "TMPDIR", "SHELL", "USER"];
  const out: Record<string, string> = {};
  for (const k of keep) {
    const v = env[k];
    if (v !== undefined && !v.startsWith("()")) out[k] = v;
  }
  return out;
}

export function realIo(): CliIo {
  return {
    stdout: (s) => process.stdout.write(s),
    stderr: (s) => process.stderr.write(s),
    env: process.env,
    readFile: (p) => readFileSync(p, "utf8"),
  };
}
