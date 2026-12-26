/**
 * Peittää stdio-komennon argumenteista salaisuudelta näyttävät arvot ennen kuin komento tulostuu
 * raporttiin (teksti, JSON, CI-loki). Komento itse käynnistetään aina alkuperäisillä argumenteilla.
 *
 * Peitetään:
 *  - salaiselta kuulostavan lipun arvo: `--token xyz`, `--api-key=xyz` (vain pitkät liput: lyhyet kuten `-p` ovat monitulkintaisia)
 *  - ympäristömuuttujamuotoinen sijoitus: `API_KEY=xyz` (esim. `env API_KEY=xyz node server.js`)
 *  - URL:n käyttäjätunnus/salasana, kyselyparametrit ja fragmentti: `https://u:p@host/x?key=1#t=2` -> `https://***@host/x?***#***`
 *    (fragmentissa kulkee esim. OAuthin `#access_token=...`)
 *  - JSON-muotoinen argumentti: salaiselta kuulostavan avaimen arvo, `--config '{"apiKey":"xyz"}'` -> `{"apiKey":"***"}`
 *  - HTTP-otsakkeen muotoinen arvo salaiselta kuulostavalla nimellä: `Authorization: Bearer xyz` -> `Authorization: ***`
 * URL ja otsake peitetään myös, kun ne on upotettu lipun tai sijoituksen arvoon (`--url=...`, `DATABASE_URL=...`).
 * Salaiseksi luetaan myös nimi, jonka viimeinen osa on `key` tai `pat` (`OPENAI_KEY`, `--key`, `--openai-key`, `GITHUB_PAT`).
 * Osa erotetaan merkeillä `-`, `_` tai `.`, joten `--keyboard`, `MONKEY` ja `--key-file` eivät osu.
 */
const SECRET_NAME = /(token|secret|passw(or)?d|passwd|pwd|api[-_]?key|apikey|access[-_]?key|private[-_]?key|client[-_]?secret|auth|credential|bearer|cookie|session)/i;
const MASK = "***";
/** Tätä lyhyempiä arvoja ei peitetä: ne osuisivat tavalliseen tekstiin (esim. "1", "true", "dev"). */
export const MIN_KNOWN_SECRET = 8;

/** Nimen viimeinen osa `key` tai `pat` (henkilökohtainen käyttötunniste, esim. GitHubin PAT). */
const SECRET_SUFFIX = /(^|[-_.])(key|pat)$/i;

function looksSecret(name: string): boolean {
  return SECRET_NAME.test(name) || SECRET_SUFFIX.test(name.replace(/^-+/, ""));
}

function maskUrl(arg: string): string {
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(arg)) return arg;
  let u: URL;
  try {
    u = new URL(arg);
  } catch {
    return arg;
  }
  if (!u.username && !u.password && !u.search && !u.hash) return arg;
  const auth = u.username || u.password ? `${MASK}@` : "";
  const query = u.search ? `?${MASK}` : "";
  const hash = u.hash ? `#${MASK}` : "";
  return `${u.protocol}//${auth}${u.host}${u.pathname}${query}${hash}`;
}

function maskHeader(arg: string): string {
  const h = /^([A-Za-z][A-Za-z0-9_-]*)\s*:\s*(.*)$/s.exec(arg);
  if (!h || h[2].startsWith("//") || !looksSecret(h[1])) return arg;
  return `${h[1]}: ${MASK}`;
}

const JSON_MAX_DEPTH = 20;

/** Peittää JSON-arvosta salaiselta kuulostavien avainten arvot kokonaan ja muista merkkijonoista URL- ja otsakesalaisuudet. `state.changed` kertoo, peitettiinkö jotain (ei vertailua JSON.stringify(parsed):llä, joka kaatuu syvään JSONiin). */
function maskJson(v: unknown, depth: number, state: { changed: boolean }): unknown {
  if (depth > JSON_MAX_DEPTH) {
    state.changed = true;
    return MASK;
  }
  if (typeof v === "string") {
    const m = maskUrlOrHeader(v);
    if (m !== v) state.changed = true;
    return m;
  }
  if (Array.isArray(v)) return v.map((x) => maskJson(x, depth + 1, state));
  if (typeof v === "object" && v !== null) {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) {
      if (looksSecret(k) && x !== null && x !== "") {
        out[k] = MASK;
        state.changed = true;
      } else out[k] = maskJson(x, depth + 1, state);
    }
    return out;
  }
  return v;
}

/** Esim. `--config '{"apiKey":"..."}'` (Smitheryn ja monen MCP-palvelimen tapa välittää asetukset). Jos mitään ei peitetty, alkuperäinen muotoilu säilyy. Jos jäsennys kaatuu muuhun kuin syntaksivirheeseen (esim. RangeError), koko arvo peitetään (fail closed). */
function maskJsonArg(value: string): string | undefined {
  const t = value.trim();
  if (!(t.startsWith("{") || t.startsWith("["))) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(t);
  } catch (e) {
    return e instanceof SyntaxError ? undefined : MASK;
  }
  try {
    const state = { changed: false };
    const masked = maskJson(parsed, 0, state);
    return state.changed ? JSON.stringify(masked) : value;
  } catch {
    return MASK;
  }
}

function maskUrlOrHeader(value: string): string {
  return maskHeader(maskUrl(value));
}

function maskValue(value: string): string {
  return maskJsonArg(value) ?? maskUrlOrHeader(value);
}

export function redactArgs(argv: readonly string[]): string[] {
  const out: string[] = [];
  let maskNext = false;
  for (const arg of argv) {
    if (maskNext) {
      out.push(MASK);
      maskNext = false;
      continue;
    }
    const long = /^(--?[A-Za-z][\w.-]*)(=(.*))?$/s.exec(arg);
    if (long && long[1].startsWith("--") && looksSecret(long[1])) {
      if (long[2] !== undefined) out.push(`${long[1]}=${MASK}`);
      else {
        out.push(arg);
        maskNext = true;
      }
      continue;
    }
    if (long && long[2] !== undefined) {
      out.push(`${long[1]}=${maskValue(long[3])}`);
      continue;
    }
    const assign = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s.exec(arg);
    if (assign && looksSecret(assign[1])) {
      out.push(`${assign[1]}=${MASK}`);
      continue;
    }
    if (assign) {
      out.push(`${assign[1]}=${maskValue(assign[2])}`);
      continue;
    }
    out.push(maskValue(arg));
  }
  return out;
}

/** Poimii peitettävät arvot: vähintään MIN_KNOWN_SECRET merkkiä, pisin ensin (ettei lyhyempi arvo riko pidemmän peittoa). */
export function knownSecrets(values: readonly (string | undefined)[]): string[] {
  const set = new Set(values.filter((v): v is string => typeof v === "string" && v.length >= MIN_KNOWN_SECRET));
  return [...set].sort((a, b) => b.length - a.length);
}

/**
 * Peittää tekstistä arvot, jotka mcp-doctor itse sai salaisuuksina (--env-muuttujien arvot ja --bearer-env-token).
 * Palvelin voi kaikuttaa ne takaisin stderr-tekstissä, virheilmoituksessa tai työkalun vastauksessa, ja ne päätyisivät
 * muuten raporttiin ja CI-lokiin. Tämä ei arvaa: vain täsmälleen tunnetut arvot peitetään.
 */
export function maskSecrets(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const s of secrets) if (s !== "") out = out.split(s).join(MASK);
  return out;
}

/**
 * Kuten maskSecrets, mutta tekstille, jonka alku on voitu katkaista (esim. stderr-puskurin viimeiset merkit):
 * jos teksti alkaa salaisuuden loppuosalla, sekin peitetään.
 */
export function maskSecretsTail(text: string, secrets: readonly string[]): string {
  let head = text;
  for (const s of secrets) {
    for (let k = 1; k < s.length; k++) {
      if (head.startsWith(s.slice(k))) {
        head = MASK + head.slice(s.length - k);
        break;
      }
    }
  }
  return maskSecrets(head, secrets);
}
