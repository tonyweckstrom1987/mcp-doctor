import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { main, pathTailForms, queryValueForms } from "../src/cli.js";
import { NODE, fixture, makeIo } from "./helpers.js";

const good = ["--", NODE, fixture("good-server.mjs")];

describe("CLI: ohje ja käyttövirheet (exit 2)", () => {
  it("--help tulostaa ohjeen ja palauttaa 0", async () => {
    const io = makeIo();
    expect(await main(["--help"], io)).toBe(0);
    expect(io.out).toContain("Käyttö:");
  });

  it.each([
    ["tuntematon valinta", ["--outo", "--", "x"]],
    ["ylimääräinen argumentti ilman --", ["foo"]],
    ["ei palvelinta", ["--json"]],
    ["sekä --url että komento", ["--url", "http://localhost:1/mcp", "--", "x"]],
    ["valinta ilman arvoa", ["--smoke"]],
    ["virheellinen aikakatkaisu", ["--timeout-ms", "abc", "--", "x"]],
    ["nolla aikakatkaisu", ["--timeout-ms", "0", "--", "x"]],
    ["aikakatkaisu yli ajastimen ylärajan", ["--timeout-ms", "2147483648", "--", "x"]],
    ["virheellinen url", ["--url", "ei-osoite"]],
    ["ftp-osoite", ["--url", "ftp://example.com/x"]],
    ["--env url:n kanssa", ["--url", "http://localhost:1/mcp", "--env", "X"]],
    ["--bearer-env stdion kanssa", ["--bearer-env", "X", "--", "x"]],
    ["--bearer-env tyhjä muuttuja", ["--url", "http://localhost:1/mcp", "--bearer-env", "EI_ASETETTU"]],
    ["--env-muuttujaa ei ole", ["--env", "EI_ASETETTU_X", "--", "x"]],
    ["savuajotiedostoa ei löydy", ["--smoke", "puuttuu.json", "--", "x"]],
    ["savuajotiedosto rikki", ["--smoke", "rikki.json", "--", "x"]],
    ["--smoke kahdesti", ["--smoke", "a", "--smoke", "b", "--", "x"]],
  ] as const)("%s", async (_nimi, argv) => {
    const io = makeIo({}, { "rikki.json": "{" });
    delete io.env.EI_ASETETTU;
    delete io.env.EI_ASETETTU_X;
    expect(await main([...argv], io)).toBe(2);
    expect(io.err).toContain("Virhe:");
  });
});

describe("CLI: ilman argumentteja", () => {
  it("tulostaa ohjeen stderriin ja palauttaa 2", async () => {
    const io = makeIo();
    expect(await main([], io)).toBe(2);
    expect(io.err).toContain("Käyttö:");
    expect(io.out).toBe("");
  });
});

describe("CLI: stdio-palvelin", () => {
  it("kunnossa oleva palvelin: exit 0 ja tekstiraportti", async () => {
    const io = makeIo();
    expect(await main(good, io)).toBe(0);
    expect(io.out).toContain("Palvelin: hyva-palvelin 1.2.3, 5 työkalua");
    expect(io.out).toContain("-> OK");
  });

  it("viallinen palvelin: exit 1 ja löydökset tulosteessa", async () => {
    const io = makeIo();
    expect(await main(["--", NODE, fixture("bad-tools-server.mjs")], io)).toBe(1);
    expect(io.out).toContain("[TOOL_DUPLICATE]");
    expect(io.out).toContain("EPÄONNISTUI");
  });

  it("--json tulostaa jäsennettävän raportin", async () => {
    const io = makeIo();
    expect(await main(["--json", ...good], io)).toBe(0);
    const r = JSON.parse(io.out);
    expect(r.version).toBe(1);
    expect(r.ok).toBe(true);
    expect(r.server.name).toBe("hyva-palvelin");
    expect(r.toolCount).toBe(5);
  });

  it("--smoke ajaa tiedostossa nimetyt kutsut", async () => {
    const spec = JSON.stringify({ calls: [{ tool: "greet", arguments: { name: "Tony" } }, { tool: "always_fails", expectError: true }] });
    const io = makeIo({}, { "savu.json": spec });
    expect(await main(["--smoke", "savu.json", ...good], io)).toBe(0);
    expect(io.out).toMatch(/OK\s+greet \(\d+ ms\)/);
    expect(io.out).toMatch(/OK\s+always_fails/);
  });

  it("--smoke: epäonnistunut kutsu antaa exit 1", async () => {
    const io = makeIo({}, { "savu.json": JSON.stringify([{ tool: "always_fails" }]) });
    expect(await main(["--smoke", "savu.json", ...good], io)).toBe(1);
    expect(io.out).toContain("SMOKE_TOOL_ERROR");
  });

  it("--strict: varoitus kaataa ajon, ilman sitä ei", async () => {
    const files = { "savu.json": JSON.stringify([{ tool: "empty_result" }]) };
    expect(await main(["--smoke", "savu.json", ...good], makeIo({}, files))).toBe(0);
    expect(await main(["--strict", "--smoke", "savu.json", ...good], makeIo({}, files))).toBe(1);
  });

  it("palvelin ei näe vanhempaa ympäristöä, ellei sitä välitetä --env:llä", async () => {
    const probe = fixture("env-probe-server.mjs");
    const io = makeIo({ SALAINEN_ARVO: "ei-saa-nakya", VALITETTU: "nakyy" });
    expect(await main(["--env", "VALITETTU", "--smoke", "e.json", "--", NODE, probe], { ...io, readFile: () => JSON.stringify([{ tool: "env", arguments: { name: "SALAINEN_ARVO" } }, { tool: "env", arguments: { name: "VALITETTU" } }]) })).toBe(0);
    expect(io.out).toContain("OK");
  });

  it("aikakatkaisu --timeout-ms:llä", async () => {
    const io = makeIo({}, { "s.json": JSON.stringify([{ tool: "slow", arguments: { ms: 6000 } }]) });
    expect(await main(["--timeout-ms", "1500", "--smoke", "s.json", ...good], io)).toBe(1);
    expect(io.out).toContain("SMOKE_CALL_FAILED");
  });

  it("--total-timeout-ms katkaisee monen kutsun savuajon", async () => {
    const io = makeIo({}, { "s.json": JSON.stringify([{ tool: "slow", arguments: { ms: 1500 } }, { tool: "slow", arguments: { ms: 1500 } }, { tool: "slow", arguments: { ms: 1500 } }]) });
    expect(await main(["--total-timeout-ms", "2000", "--smoke", "s.json", ...good], io)).toBe(1);
    expect(io.out).toContain("TOTAL_TIMEOUT");
  });

  it.each([["0"], ["-5"], ["1.5"], ["abc"]])("--total-timeout-ms %s on käyttövirhe", async (v) => {
    const io = makeIo();
    expect(await main(["--total-timeout-ms", v, ...good], io)).toBe(2);
    expect(io.err).toContain("--total-timeout-ms");
  });
});

describe("CLI: HTTP-palvelin", () => {
  let http: Server;
  let url: string;
  const TOKEN = "testitoken-1234567890";

  beforeAll(async () => {
    http = createServer(async (req, res) => {
      if (req.headers.authorization !== `Bearer ${TOKEN}`) {
        res.writeHead(401, { "content-type": "application/json" }).end(JSON.stringify({ error: "unauthorized" }));
        return;
      }
      const server = new McpServer({ name: "http-palvelin", version: "9.9.9" });
      server.registerTool("ping", { description: "Vastaa pongilla testejä varten.", inputSchema: { n: z.number().optional().describe("Mikä tahansa luku") } }, async () => ({
        content: [{ type: "text", text: "pong" }],
      }));
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      res.on("close", () => void transport.close());
      await server.connect(transport);
      await transport.handleRequest(req, res);
    });
    await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
    url = `http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`;
  });

  afterAll(() => new Promise<void>((r) => http.close(() => r())));

  it("oikea token: exit 0, savuajo toimii", async () => {
    const io = makeIo({ DOCTOR_TOKEN: TOKEN }, { "s.json": JSON.stringify([{ tool: "ping" }]) });
    expect(await main(["--url", url, "--bearer-env", "DOCTOR_TOKEN", "--smoke", "s.json"], io)).toBe(0);
    expect(io.out).toContain("Palvelin: http-palvelin 9.9.9, 1 työkalua");
    expect(io.out).toMatch(/OK\s+ping/);
    expect(io.err).not.toContain("salaamattomana"); // localhost: ei varoitusta
  });

  it("token salaamattomalla http-yhteydellä muualle kuin localhostiin: varoitus", async () => {
    const io = makeIo({ DOCTOR_TOKEN: TOKEN });
    await main(["--url", "http://palvelin.invalid/mcp", "--bearer-env", "DOCTOR_TOKEN", "--timeout-ms", "1000"], io);
    expect(io.err).toContain("salaamattomana");
    expect(io.err).not.toContain(TOKEN);
  });

  it("väärä token: yhteysvirhe (exit 1), tokenia ei tulosteta", async () => {
    const io = makeIo({ DOCTOR_TOKEN: "vaara-token-xxxxxxxxxx" });
    expect(await main(["--url", url, "--bearer-env", "DOCTOR_TOKEN"], io)).toBe(1);
    expect(io.out).toContain("CONNECT_FAILED");
    expect(io.out + io.err).not.toContain("vaara-token-xxxxxxxxxx");
  });

  it("ei tokenia: yhteysvirhe (exit 1)", async () => {
    const io = makeIo();
    expect(await main(["--url", url], io)).toBe(1);
    expect(io.out).toContain("CONNECT_FAILED");
  });

  it("--auth: 401 ilman WWW-Authenticatea ja metatietoja raportoidaan, tokenia ei lähetetä tarkistuksessa", async () => {
    const io = makeIo({ DOCTOR_TOKEN: TOKEN });
    expect(await main(["--url", url, "--auth", "--bearer-env", "DOCTOR_TOKEN", "--json"], io)).toBe(1);
    const r = JSON.parse(io.out);
    const ids = r.findings.map((f: { id: string }) => f.id);
    expect(ids).toContain("AUTH_WWW_AUTHENTICATE_MISSING");
    expect(ids).toContain("AUTH_RESOURCE_METADATA_MISSING");
    expect(r.server.name).toBe("http-palvelin"); // varsinainen tarkastus ajetaan silti tokenilla
  });

  it("kohde tulostuu ilman kyselyparametreja ja tunnuksia", async () => {
    const io = makeIo({ DOCTOR_TOKEN: TOKEN });
    await main(["--url", `${url}?salainen=abc`, "--bearer-env", "DOCTOR_TOKEN"], io);
    expect(io.out).not.toContain("salainen");
  });
});

describe("CLI: --auth ilman tokenia", () => {
  let http: Server;
  let base: string;

  beforeAll(async () => {
    http = createServer((req, res) => {
      const json = (o: unknown) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(o));
      if (req.url === "/.well-known/oauth-protected-resource/mcp") return json({ resource: `${base}/mcp`, authorization_servers: [base] });
      if (req.url === "/.well-known/oauth-authorization-server") {
        return json({
          issuer: base,
          authorization_endpoint: `${base}/authorize`,
          token_endpoint: `${base}/token`,
          registration_endpoint: `${base}/register`,
          code_challenge_methods_supported: ["S256"],
          grant_types_supported: ["authorization_code", "refresh_token"],
        });
      }
      res.writeHead(401, { "content-type": "application/json", "www-authenticate": `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"` }).end("{}");
    });
    await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  });

  afterAll(() => new Promise<void>((r) => http.close(() => r())));

  it("kunnossa oleva OAuth-palvelin: kirjautumisvaatimus ei ole virhe (exit 0, ei CONNECT_FAILED)", async () => {
    const io = makeIo();
    expect(await main(["--url", `${base}/mcp`, "--auth", "--json"], io)).toBe(0);
    const ids = JSON.parse(io.out).findings.map((f: { id: string }) => f.id);
    expect(ids).toContain("AUTH_OK");
    expect(ids).toContain("AUTH_LOGIN_REQUIRED");
    expect(ids).not.toContain("CONNECT_FAILED");
  });

  it("tokenin kanssa CONNECT_FAILED säilyy virheenä (väärä token ei peity)", async () => {
    const io = makeIo({ DOCTOR_TOKEN: "vaara-token-xxxxxxxxxx" });
    expect(await main(["--url", `${base}/mcp`, "--auth", "--bearer-env", "DOCTOR_TOKEN", "--json"], io)).toBe(1);
    const ids = JSON.parse(io.out).findings.map((f: { id: string }) => f.id);
    expect(ids).toContain("CONNECT_FAILED");
    expect(ids).not.toContain("AUTH_LOGIN_REQUIRED");
  });
});

describe("CLI: stdio-kohde ei vuoda salaisuuksia", () => {
  it("komentorivin token ei näy teksti- eikä JSON-raportissa, mutta palvelin saa sen", async () => {
    const argv = ["--", NODE, fixture("good-server.mjs"), "--token", "SALAINEN_ARVO_42"];
    const io = makeIo();
    expect(await main(argv, io)).toBe(0);
    expect(io.out).toContain("--token ***");
    expect(io.out).not.toContain("SALAINEN_ARVO_42");
    const json = makeIo();
    await main(["--json", ...argv], json);
    expect(json.out).not.toContain("SALAINEN_ARVO_42");
  });
});

describe("CLI: odottamaton virhe (exit 3)", () => {
  it("sisäinen virhe palauttaa 3, ei käyttövirheen koodia 2", async () => {
    const io = makeIo();
    io.stdout = () => {
      throw new Error("rikki");
    };
    expect(await main(good, io)).toBe(3);
    expect(io.err).toContain("Odottamaton virhe: rikki");
  });

  it("virheviestin ohjausmerkit siivotaan (ei uutta riviä esim. ::warning::-komennolle)", async () => {
    const io = makeIo();
    io.stdout = () => {
      throw new Error("rikki\n::warning::huijaus\u001b[31m");
    };
    expect(await main(good, io)).toBe(3);
    expect(io.err).toBe("Odottamaton virhe: rikki ::warning::huijaus [31m\n");
  });
});

describe("CLI: aikarajan yläraja", () => {
  it("suurin sallittu --timeout-ms ei katkaise tervettä palvelinta heti", async () => {
    // Ennen korjausta 2^31 ms tai suurempi arvo muuttui Noden ajastimessa 1 ms:ksi ja terve palvelin sai CONNECT_FAILED.
    const io = makeIo();
    expect(await main(["--timeout-ms", "2147483647", ...good], io)).toBe(0);
    expect(io.out).not.toContain("CONNECT_FAILED");
  });

  it("liian suuri arvo on käyttövirhe eikä väärä löydös", async () => {
    const io = makeIo();
    expect(await main(["--timeout-ms", "3000000000", ...good], io)).toBe(2);
    expect(io.err).toContain("2147483647");
    expect(io.out).toBe("");
  });

  it("suuri --total-timeout-ms toimii, koska pyyntökohtainen raja rajaa ajastimen", async () => {
    const io = makeIo();
    expect(await main(["--total-timeout-ms", "3000000000", ...good], io)).toBe(0);
  });
});

describe("CLI: --url-osoitteen tunnukset ja kyselyparametrit eivät päädy tulosteisiin", () => {
  let http: Server;
  let base: string;
  const AVAIN = "kyselyavain-0987654321";

  beforeAll(async () => {
    // Palvelin kaikuttaa pyynnön osoitteen virhevastauksessa (osa palvelimista tekee näin).
    http = createServer((req, res) => {
      // Polku /dec: palvelin purkaa osoitteen ennen kaikutusta (toinen yleinen tapa).
      const u = req.url ?? "";
      // Polku /enc: palvelin purkaa arvot ja koodaa ne uudelleen tiukasti (RFC 3986, !'()* koodattuina).
      // Polku /json: palvelin toistaa puretut arvot JSON-merkkijonoina.
      // Polku /plus: lomakekoodaus kuten Pythonin quote_plus (tiukka koodaus, välilyönti +-merkkinä).
      // Polku /form: lomakekoodaus kuten URLSearchParams (myös ~ koodattuna).
      // Polku /raw: palvelin purkaa raa'an arvon decodeURIComponentilla (+ jää plussaksi) ja koodaa sen uudelleen.
      // Polku /koko: kuten /raw, mutta palvelin toistaa koko osan (nimi ja arvo) uudelleen koodattuna.
      // Polku /nopad: palvelin poistaa base64-täytteen (=) arvon lopusta ennen toistoa.
      const arvot = [...new URL(u, "http://x.invalid").searchParams].map(([k, v]) => v || k);
      const tiukka = (v: string) => encodeURIComponent(v).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
      const kaiku = u.startsWith("/dec") ? decodeURIComponent(u.replace(/\+/g, " "))
        : u.startsWith("/enc") ? arvot.map(tiukka).join(" ")
        : u.startsWith("/plus") ? arvot.map((v) => tiukka(v).replace(/%20/g, "+")).join(" ")
        : u.startsWith("/form") ? arvot.map((v) => new URLSearchParams([["", v]]).toString().slice(1)).join(" ")
        : u.startsWith("/json") ? JSON.stringify(arvot)
        : u.startsWith("/raw") ? u.slice(u.indexOf("?") + 1).split("&").map((o) => encodeURIComponent(decodeURIComponent(o.slice(o.indexOf("=") + 1)))).join(" ")
        : u.startsWith("/koko") ? u.slice(u.indexOf("?") + 1).split("&").map((o) => encodeURIComponent(decodeURIComponent(o))).join(" ")
        : u.startsWith("/nopad") ? arvot.map((v) => v.replace(/=+$/, "")).join(" ")
        : u;
      res.writeHead(400, { "content-type": "text/plain" }).end(`tuntematon pyyntö ${kaiku}`);
    });
    await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  });

  afterAll(() => new Promise<void>((r) => http.close(() => r())));

  it.each([
    ["tunnus ja salasana", "https://kayttaja:salasana-1234567@palvelin.invalid/mcp", "salasana-1234567"],
    ["pelkkä tunnus", "https://tunnus-abcdefgh@palvelin.invalid/mcp", "tunnus-abcdefgh"],
    ["lyhyt salasana", "http://u:pw7@127.0.0.1:1/mcp", "pw7"],
  ])("%s osoitteessa: käyttövirhe (exit 2) ennen yhteyttä, tunnuksia ei tulosteta", async (_n, url, salainen) => {
    const io = makeIo();
    expect(await main(["--url", url, "--timeout-ms", "1000"], io)).toBe(2);
    expect(io.err).toContain("käyttäjätunnusta tai salasanaa");
    expect(io.out + io.err).not.toContain(salainen);
  });

  it("tunnukset ja --auth: käyttövirhe, kirjautumatonta pyyntöä ei lähetetä eikä salasanaa tulosteta", async () => {
    const io = makeIo();
    expect(await main(["--url", `http://u:salasana-1234567@${base.slice("http://".length)}/mcp`, "--auth", "--json"], io)).toBe(2);
    expect(io.out + io.err).not.toContain("salasana-1234567");
  });

  it("jäsentymätön osoite, jossa on '@': osoitetta ei toisteta", async () => {
    const io = makeIo();
    expect(await main(["--url", "https://u:salasana-1234567@palvelin:eiportti/mcp"], io)).toBe(2);
    expect(io.err).toContain("Virheellinen osoite");
    expect(io.err).not.toContain("salasana-1234567");
  });

  it("jäsentymätön osoite ilman '@'-merkkiä toistetaan kuten ennen", async () => {
    const io = makeIo();
    expect(await main(["--url", "ei-osoite"], io)).toBe(2);
    expect(io.err).toContain("'ei-osoite'");
  });

  it("palvelimen kaikuttama kyselyparametrin arvo peitetään (ilman tokenia)", async () => {
    const io = makeIo();
    expect(await main(["--url", `${base}/mcp?api_key=${AVAIN}`, "--json"], io)).toBe(1);
    const r = JSON.parse(io.out);
    expect(r.findings.map((x: { id: string }) => x.id)).toContain("CONNECT_FAILED");
    expect(io.out).toContain("***");
    expect(io.out + io.err).not.toContain(AVAIN);
  });

  it("palvelimen kaikuttama kyselyparametrin arvo peitetään myös --bearer-env-tokenin kanssa", async () => {
    const io = makeIo({ DOCTOR_TOKEN: "bearer-token-1234567890" });
    expect(await main(["--url", `${base}/mcp?api_key=${AVAIN}`, "--bearer-env", "DOCTOR_TOKEN"], io)).toBe(1);
    expect(io.out).toContain("CONNECT_FAILED");
    expect(io.out + io.err).not.toContain(AVAIN);
    expect(io.out + io.err).not.toContain("bearer-token-1234567890");
  });

  it.each([
    ["%2B ja %3D sellaisenaan", "/mcp?api_key=keksitty%2Barvo%3D1234", ["keksitty%2Barvo%3D1234", "keksitty+arvo=1234"]],
    ["+ välilyöntinä", "/mcp?api_key=keksitty+arvo+1234", ["keksitty+arvo+1234", "keksitty arvo 1234"]],
    ["pienet heksat", "/mcp?api_key=keksitty%2barvo%3d1234", ["keksitty%2barvo%3d1234", "keksitty+arvo=1234"]],
    ["palvelin purkaa ennen kaikutusta", "/dec?api_key=keksitty%2Barvo%3D1234", ["keksitty%2Barvo%3D1234", "keksitty+arvo=1234"]],
  ])("koodattu kyselyparametrin arvo peitetään: %s", async (_n, polku, salaiset) => {
    const io = makeIo();
    expect(await main(["--url", `${base}${polku}`, "--json"], io)).toBe(1);
    expect(io.out).toContain("CONNECT_FAILED");
    for (const s of salaiset) expect(io.out + io.err).not.toContain(s);
    expect(io.out + io.err).not.toContain("keksitty");
  });

  it.each([
    ["parametri ilman =-merkkiä", "/mcp?keksittyavain98765", "keksittyavain98765"],
    ["parametri ilman =-merkkiä, palvelin purkaa", "/dec?keksitty%2Bavain98765", "keksitty+avain98765"],
    ["! koodattuna uudelleen (%21)", "/enc?api_key=keksitty!arvo!1234", "keksitty%21arvo%211234"],
    ["' ja ( ) koodattuina uudelleen", "/enc?api_key=keksitty'arvo(1234)", "keksitty%27arvo%281234%29"],
    ["lainausmerkki JSON-merkkijonona", "/json?api_key=keksitty%22arvo%221234", 'keksitty\\"arvo\\"1234'],
    ["kenoviiva JSON-merkkijonona", "/json?api_key=keksitty%5Carvo%5C1234", "keksitty\\\\arvo\\\\1234"],
    ["lomakekoodaus kuten quote_plus (+ ja %21)", "/plus?api_key=keksitty%20arvo!1234", "keksitty+arvo%211234"],
    ["lomakekoodaus, sulkeet koodattuina", "/plus?api_key=keksitty%20arvo(1234)", "keksitty+arvo%281234%29"],
    ["URLSearchParams koodaa myös ~-merkin", "/form?api_key=keksitty~arvo%201234", "keksitty%7Earvo+1234"],
    ["base64-täyte == ilman nimeä", "/mcp?keksittyavain98765==", "keksittyavain98765=="],
    ["base64-täyte = nimen kanssa", "/mcp?a=1&keksittyavain98765=", "keksittyavain98765="],
    ["kirjaimellinen + toistettuna %2B:nä, nimetty", "/raw?api_key=keksitty+avain98765", "keksitty%2Bavain98765"],
    ["kirjaimellinen + toistettuna %2B:nä, nimetön", "/raw?keksitty+avain98765", "keksitty%2Bavain98765"],
    ["nimetön + ja täyte ==, toistettuna %2B:nä", "/koko?keksitty+avain98765==", "keksitty%2Bavain98765%3D%3D"],
    ["nimetön + ja täyte =, toistettuna %2B:nä", "/koko?keksitty+avain98765=", "keksitty%2Bavain98765%3D"],
    ["nimetty + ja täyte ==, koko osa toistettuna", "/koko?api_key=keksitty+avain98765==", "keksitty%2Bavain98765%3D%3D"],
    ["nimetty base64-arvo toistettuna ilman täytettä", "/nopad?api_key=keksittyavain98765==", "keksittyavain98765"],
  ])("kaikutettu kyselyarvo peitetään: %s", async (_n, polku, kaikumuoto) => {
    const io = makeIo();
    expect(await main(["--url", `${base}${polku}`, "--json"], io)).toBe(1);
    const r = JSON.parse(io.out);
    expect(r.findings.map((x: { id: string }) => x.id)).toContain("CONNECT_FAILED");
    expect(io.out).toContain("***");
    // Raportti on JSONia, joten tarkistetaan sekä raaka tuloste että purettu viesti.
    const viestit = r.findings.map((x: { message: string }) => x.message).join("\n");
    expect(viestit).not.toContain(kaikumuoto);
    expect(viestit + io.err).not.toContain("keksitty");
  });

  it.each([
    ["&-merkki ilman ?-merkkiä", "/mcp&api_key=keksitty-polkuavain-123", "keksitty-polkuavain-123"],
    [";-erotin", "/mcp;token=keksitty-polkuavain-123", "keksitty-polkuavain-123"],
    ["nimetön arvo &-merkin jälkeen", "/mcp&keksittypolkuavain98765==", "keksittypolkuavain98765"],
    ["kaksi parametria polussa", "/mcp&a=1&api_key=keksitty-polkuavain-123", "keksitty-polkuavain-123"],
    ["koodattu & (%26)", "/mcp%26api_key=keksitty-polkuavain-123", "keksitty-polkuavain-123"],
    ["koodattu ; (%3B)", "/mcp%3Btoken=keksitty-polkuavain-123", "keksitty-polkuavain-123"],
    ["koodattu ? (%3F)", "/mcp%3Fapi_key=keksitty-polkuavain-123", "keksitty-polkuavain-123"],
    ["pienet heksat (%3f)", "/mcp%3fapi_key=keksitty-polkuavain-123", "keksitty-polkuavain-123"],
    ["kokonaan koodattu loppu", "/mcp%3Fa%3D1%26api_key%3Dkeksitty-polkuavain-123", "keksitty-polkuavain-123"],
    ["kahdesti koodattu & (%2526)", "/mcp%2526api_key=keksitty-polkuavain-123", "keksitty-polkuavain-123"],
    ["kahdesti koodattu ; (%253B)", "/mcp%253Btoken=keksitty-polkuavain-123", "keksitty-polkuavain-123"],
    ["kahdesti koodattu ? pienin heksoin (%253f)", "/mcp%253fapi_key=keksitty-polkuavain-123", "keksitty-polkuavain-123"],
    ["kahdesti koodattu loppu", "/mcp%253Fa%253D1%2526api_key%253Dkeksitty-polkuavain-123", "keksitty-polkuavain-123"],
    ["kolmesti koodattu &", "/mcp%252526api_key%25253Dkeksitty-polkuavain-123", "keksitty-polkuavain-123"],
  ])("jäsentyvä osoite, kysely polussa ilman ?-merkkiä (%s): ei kohderivillä eikä kaikussa", async (_n, polku, salainen) => {
    const io = makeIo();
    expect(await main(["--url", `${base}${polku}`, "--json"], io)).toBe(1);
    const r = JSON.parse(io.out);
    expect(r.target).toBe(`${base}/mcp`);
    expect(r.findings.map((x: { id: string }) => x.id)).toContain("CONNECT_FAILED");
    expect(io.out).toContain("***");
    expect(io.out + io.err).not.toContain(salainen);
    expect(io.err).toContain("käytä ?-merkkiä");
  });

  it("jäsentyvä osoite, kysely polussa: tekstiraportin otsikkorivi ilman avainta", async () => {
    const io = makeIo();
    expect(await main(["--url", `${base}/mcp&api_key=keksitty-polkuavain-123`], io)).toBe(1);
    expect(io.out).toContain(`mcp-doctor: ${base}/mcp\n`);
    expect(io.out + io.err).not.toContain("keksitty-polkuavain-123");
  });

  it("polku ilman &- tai ;-merkkiä: ei varoitusta, kohde ennallaan", async () => {
    const io = makeIo();
    expect(await main(["--url", `${base}/mcp/v1?x=1`, "--json"], io)).toBe(1);
    expect(JSON.parse(io.out).target).toBe(`${base}/mcp/v1`);
    expect(io.err).not.toContain("käytä ?-merkkiä");
  });

  it.each([
    ["&-merkki ilman ?-merkkiä", "https://palvelin.invalid:eiportti/mcp&api_key=salainen-arvo-123", "'https://palvelin.invalid:eiportti/mcp'"],
    [";-erotin", "ei-osoite;token=salainen-arvo-123", "'ei-osoite'"],
  ])("jäsentymätön osoite: %s, loppua ei toisteta", async (_n, url, alku) => {
    const io = makeIo();
    expect(await main(["--url", url], io)).toBe(2);
    expect(io.err).toContain(alku);
    expect(io.err).not.toContain("salainen-arvo-123");
  });

  it("jäsentymätön osoite ilman '@'-merkkiä: kyselyosaa ja fragmenttia ei toisteta", async () => {
    const io = makeIo();
    expect(await main(["--url", "ei-osoite?api_key=salainen-arvo-123#token=frag-salainen-9"], io)).toBe(2);
    expect(io.err).toContain("'ei-osoite'");
    expect(io.err).not.toContain("salainen-arvo-123");
    expect(io.err).not.toContain("frag-salainen-9");
  });

  it("lyhyt kyselyparametrin arvo (alle 8 merkkiä) ei peitä tavallista tekstiä", async () => {
    const io = makeIo();
    expect(await main(["--url", `${base}/mcp?v=1`, "--json"], io)).toBe(1);
    expect(JSON.parse(io.out).target).toBe(`${base}/mcp`);
  });
});

describe("queryValueForms", () => {
  it("palauttaa raa'an, puretun ja uudelleen koodatut muodot", () => {
    const f = queryValueForms(new URL("https://x.invalid/mcp?a=k%2Bv%3D1&b=c+d&lippu"));
    expect(f).toEqual(expect.arrayContaining(["k%2Bv%3D1", "k+v=1", "k%2bv%3d1", "c+d", "c d", "c%20d"]));
  });
  it("osa ilman =-merkkiä, tiukka koodaus ja JSON-muoto mukana", () => {
    const f = queryValueForms(new URL("https://x.invalid/mcp?avain%21abc&b=x!y%22z"));
    expect(f).toEqual(expect.arrayContaining(["avain%21abc", "avain!abc", "x%21y%22z", 'x!y\\"z']));
  });
  it("lomakekoodatut muodot mukana", () => {
    const f = queryValueForms(new URL("https://x.invalid/mcp?k=a%20b!c~d"));
    expect(f).toEqual(expect.arrayContaining(["a+b%21c~d", "a+b%21c%7Ed", "a+b%21c%7ed"]));
  });
  it("pelkkä =-täyte: koko osa on arvo", () => {
    const f = queryValueForms(new URL("https://x.invalid/mcp?avainABC123==&b=c"));
    expect(f).toEqual(expect.arrayContaining(["avainABC123==", "avainABC123%3D%3D", "avainABC123"]));
  });
  it("tavallinen arvo, jossa = keskellä, ei lisää nimeä arvoksi", () => {
    const f = queryValueForms(new URL("https://x.invalid/mcp?nimi=a=b"));
    expect(f).not.toContain("nimi=a=b");
    expect(f).not.toContain("nimi");
  });
  it("kirjaimellinen +: myös %2B-muoto (+ ei välilyöntinä)", () => {
    const f = queryValueForms(new URL("https://x.invalid/mcp?k=ab+cd%3D&ef+gh"));
    expect(f).toEqual(expect.arrayContaining(["ab%2Bcd%3D", "ab%2bcd%3d", "ab+cd=", "ef%2Bgh"]));
  });
  it("nimetön +-arvo, jonka perässä on vain =-täyte: koko osa %2B-muodossa", () => {
    const f = queryValueForms(new URL("https://x.invalid/mcp?ab+cd==&ef+gh=&k=ij+kl="));
    expect(f).toEqual(expect.arrayContaining(["ab%2Bcd%3D%3D", "ab%2Bcd", "ef%2Bgh%3D", "ef%2Bgh", "ij%2Bkl%3D"]));
  });
  it("virheellinen %-koodaus +-arvossa ei kaada", () => {
    const f = queryValueForms(new URL("https://x.invalid/mcp?k=ab+%zz"));
    expect(f).toContain("ab+%zz");
    expect(f).not.toContain("ab%2B%25zz");
  });
  it("täytteinen arvo: myös täytteetön muoto, ilman täytettä ei lisää mitään", () => {
    expect(queryValueForms(new URL("https://x.invalid/mcp?k=avainABC123%3D%3D"))).toContain("avainABC123");
    const f = queryValueForms(new URL("https://x.invalid/mcp?k=avainABC123"));
    expect(f.filter((x) => x === "avainABC123").length).toBeGreaterThan(0);
    expect(f.some((x) => x.length < "avainABC123".length)).toBe(false);
  });
  it("ei kyselyä: tyhjä lista", () => {
    expect(queryValueForms(new URL("https://x.invalid/mcp"))).toEqual([]);
  });
});

describe("pathTailForms", () => {
  it("ilman &- tai ;-merkkiä polku säilyy eikä arvoja ole", () => {
    expect(pathTailForms(new URL("https://h.invalid/mcp/v1"))).toEqual({ pathname: "/mcp/v1", values: [] });
  });

  it("&-merkin jälkeinen arvo palautetaan ja polku katkaistaan", () => {
    const t = pathTailForms(new URL("https://h.invalid/mcp&api_key=keksitty+avain98765"));
    expect(t.pathname).toBe("/mcp");
    expect(t.values).toContain("keksitty+avain98765");
    expect(t.values).toContain("keksitty%2Bavain98765");
  });

  it(";-erottimet käsitellään kuten &", () => {
    const t = pathTailForms(new URL("https://h.invalid/mcp;a=1;token=keksittyavain98765=="));
    expect(t.pathname).toBe("/mcp");
    expect(t.values).toContain("keksittyavain98765==");
    expect(t.values).toContain("keksittyavain98765");
  });

  it("koodattu erotin (%26, %3B, %3F, pienet heksat) katkaisee polun kuten &", () => {
    for (const e of ["%26", "%3B", "%3F", "%3b", "%3f"]) {
      const t = pathTailForms(new URL(`https://h.invalid/mcp${e}api_key=keksittyavain98765`));
      expect(t.pathname).toBe("/mcp");
      expect(t.values).toContain("keksittyavain98765");
    }
  });

  it("kokonaan koodattu loppu: arvo puretusta muodosta ja raaka loppu kokonaisena", () => {
    const t = pathTailForms(new URL("https://h.invalid/mcp%26a%3D1%3Bapi_key%3Dkeksitty%2Bavain98765"));
    expect(t.pathname).toBe("/mcp");
    expect(t.values).toEqual(expect.arrayContaining(["keksitty+avain98765", "keksitty%2Bavain98765", "a%3D1%3Bapi_key%3Dkeksitty%2Bavain98765"]));
  });

  it("virheellinen %-koodaus koodatun erottimen jälkeen ei kaada", () => {
    const t = pathTailForms(new URL("https://h.invalid/mcp%26api_key=keksitty%zzavain98765"));
    expect(t.pathname).toBe("/mcp");
    expect(t.values).toContain("keksitty%zzavain98765");
  });

  it("muu koodattu merkki polussa (%2F, %20) ei katkaise", () => {
    expect(pathTailForms(new URL("https://h.invalid/a%2Fb/mcp%20v1"))).toEqual({ pathname: "/a%2Fb/mcp%20v1", values: [] });
  });

  it("pelkkä &-merkki lopussa: polku katkaistaan, arvoja ei ole", () => {
    expect(pathTailForms(new URL("https://h.invalid/mcp&"))).toEqual({ pathname: "/mcp", values: [] });
  });
});

describe("CLI: --auth ja polun avain, jonka perässä on /-loppu", () => {
  let http: Server;
  let base: string;

  beforeAll(async () => {
    // 401 ilman WWW-Authenticatea, well-known-osoitteet 404: AUTH_RESOURCE_METADATA_MISSING listaa kokeillut osoitteet,
    // ja wellKnown() poistaa polun loppukauttaviivan, joten avain näkyi ilman sitä (faktantarkastus 31.12.2026, osa 65).
    http = createServer((req, res) => {
      if (req.url?.startsWith("/.well-known/")) return res.writeHead(404).end();
      res.writeHead(401, { "content-type": "application/json" }).end("{}");
    });
    await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  });

  afterAll(() => new Promise<void>((r) => http.close(() => r())));

  it.each([
    ["koodattu & (%26) ja /-loppu", "/mcp%26api_key=keksitty98765/"],
    ["&-merkki ja /-loppu", "/mcp&api_key=keksitty98765/"],
    [";-erotin ja kaksi /-merkkiä", "/mcp;token=keksitty98765//"],
    ["avaimen perässä polun osa", "/mcp%26api_key=keksitty98765/v1"],
  ])("%s: avain ei näy AUTH-löydöksissä", async (_n, polku) => {
    const io = makeIo();
    await main(["--url", `${base}${polku}`, "--auth", "--json"], io);
    const r = JSON.parse(io.out);
    expect(r.findings.map((x: { id: string }) => x.id)).toContain("AUTH_RESOURCE_METADATA_MISSING");
    expect(io.out + io.err).not.toContain("keksitty98765");
    expect(io.out).toContain("***");
  });

  it("tekstiraportti: avain ei näy", async () => {
    const io = makeIo();
    await main(["--url", `${base}/mcp%26api_key=keksitty98765/`, "--auth"], io);
    expect(io.out + io.err).not.toContain("keksitty98765");
  });
});

describe("pathTailForms: moneen kertaan koodattu erotin", () => {
  it("kahdesti koodattu & ja =: arvo puretusta muodosta", () => {
    const t = pathTailForms(new URL("https://h.invalid/mcp%2526api_key%253Dkeksittyavain98765"));
    expect(t.pathname).toBe("/mcp");
    expect(t.values).toContain("keksittyavain98765");
  });

  it("koodattu %-merkki ilman erotinta (%2525, %252F) ei katkaise polkua", () => {
    expect(pathTailForms(new URL("https://h.invalid/a%2525b/mcp%252Fv1"))).toEqual({ pathname: "/a%2525b/mcp%252Fv1", values: [] });
  });

  it("virheellinen koodaus toisella purkukierroksella ei kaada", () => {
    const t = pathTailForms(new URL("https://h.invalid/mcp%2526api_key%253Dkeksitty%25zzavain98765"));
    expect(t.pathname).toBe("/mcp");
    expect(t.values.length).toBeGreaterThan(0);
  });
});

describe("pathTailForms: /-loppu", () => {
  it("arvo myös ilman loppukauttaviivaa ja /-osina", () => {
    const t = pathTailForms(new URL("https://h.invalid/mcp%26api_key=keksittyavain98765/v1/"));
    expect(t.pathname).toBe("/mcp");
    expect(t.values).toEqual(expect.arrayContaining(["keksittyavain98765/v1/", "keksittyavain98765", "keksittyavain98765/v1"]));
  });

  it("ilman /-merkkiä arvot ennallaan", () => {
    const t = pathTailForms(new URL("https://h.invalid/mcp&api_key=keksittyavain98765"));
    expect(t.values.some((x) => x.includes("/"))).toBe(false);
  });
});
