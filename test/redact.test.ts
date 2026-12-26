import { describe, expect, it } from "vitest";
import { redactArgs } from "../src/redact.js";

describe("redactArgs: salaisuudet peitetään tulostettavasta komennosta", () => {
  it.each([
    [["node", "s.js", "--token", "abc123"], "node s.js --token ***"],
    [["node", "s.js", "--api-key=abc123"], "node s.js --api-key=***"],
    [["node", "s.js", "--apiKey", "abc123"], "node s.js --apiKey ***"],
    [["node", "s.js", "--password", "p4ss", "--port", "3000"], "node s.js --password *** --port 3000"],
    [["node", "s.js", "--client_secret=x"], "node s.js --client_secret=***"],
    [["env", "GITHUB_TOKEN=ghp_abc", "node", "s.js"], "env GITHUB_TOKEN=*** node s.js"],
    [["node", "s.js", "https://user:pw@api.example.com/v1?key=abc"], "node s.js https://***@api.example.com/v1?***"],
    [["node", "s.js", "--db", "postgres://u:p@db:5432/x"], "node s.js --db postgres://***@db:5432/x"],
  ])("%j", (argv, expected) => {
    const joined = redactArgs(argv).join(" ");
    expect(joined).toBe(expected);
    for (const secret of ["abc123", "p4ss", "ghp_abc", "user:pw", "key=abc", "u:p@"]) expect(joined).not.toContain(secret);
  });

  it.each([
    [["node", "server.js"]],
    [["npx", "-y", "@scope/server-memory"]],
    [["node", "s.js", "--port", "3000", "--verbose"]],
    [["node", "s.js", "https://api.example.com/v1"]],
    [["python", "-m", "server", "MODE=dev"]],
  ])("tavalliset argumentit pysyvät ennallaan: %j", (argv) => {
    expect(redactArgs(argv)).toEqual(argv);
  });

  it.each([
    [["node", "s.js", "--url=https://u:pw1@api.example.com/v1?key=abc"], "node s.js --url=https://***@api.example.com/v1?***"],
    [["env", "DATABASE_URL=postgres://u:pw1@db:5432/x", "node", "s.js"], "env DATABASE_URL=postgres://***@db:5432/x node s.js"],
    [["node", "s.js", "--header", "Authorization: Bearer abc123"], "node s.js --header Authorization: ***"],
    [["node", "s.js", "-H", "X-Api-Key:abc123"], "node s.js -H X-Api-Key: ***"],
    [["node", "s.js", "--header=Authorization: Bearer abc123"], "node s.js --header=Authorization: ***"],
  ])("lipun tai sijoituksen sisään upotettu salaisuus peitetään: %j", (argv, expected) => {
    const joined = redactArgs(argv).join(" ");
    expect(joined).toBe(expected);
    for (const secret of ["abc123", "pw1", "key=abc"]) expect(joined).not.toContain(secret);
  });

  it.each([
    [["node", "s.js", "--url=https://api.example.com/v1"]],
    [["node", "s.js", "--header", "Accept: application/json"]],
    [["node", "s.js", "HOME_URL=https://example.com/"]],
    [["node", "s.js", "--time=12:30"]],
  ])("upotetut tavalliset arvot pysyvät ennallaan: %j", (argv) => {
    expect(redactArgs(argv)).toEqual(argv);
  });

  it("salaisen lipun jälkeinen arvo peitetään, vaikka se olisi viimeinen argumentti -- ei kaadu", () => {
    expect(redactArgs(["node", "s.js", "--token"])).toEqual(["node", "s.js", "--token"]);
  });

  it("ei muuta syötetaulukkoa (palvelin käynnistetään alkuperäisillä argumenteilla)", () => {
    const argv = ["node", "s.js", "--token", "abc"];
    redactArgs(argv);
    expect(argv).toEqual(["node", "s.js", "--token", "abc"]);
  });
  it.each([
    [["node", "s.js", "https://app.example.com/cb#access_token=abc123&type=bearer"], "node s.js https://app.example.com/cb#***"],
    [["node", "s.js", "--url=https://api.example.com/v1?key=abc123#sig=abc123"], "node s.js --url=https://api.example.com/v1?***#***"],
    [["env", "CALLBACK=https://u:pw1@h.example.com/x#tok=abc123", "node", "s.js"], "env CALLBACK=https://***@h.example.com/x#*** node s.js"],
  ])("URL:n fragmentti peitetään (esim. OAuthin #access_token): %j", (argv, expected) => {
    const joined = redactArgs(argv).join(" ");
    expect(joined).toBe(expected);
    for (const secret of ["abc123", "pw1"]) expect(joined).not.toContain(secret);
  });

  it.each([
    [["npx", "srv", "--config", '{"apiKey":"abc123","region":"eu"}'], 'npx srv --config {"apiKey":"***","region":"eu"}'],
    [["npx", "srv", '--config={"auth":{"user":"u","pass":"abc123"},"port":3000}'], 'npx srv --config={"auth":"***","port":3000}'],
    [["node", "s.js", "SETTINGS={\"servers\": [{\"url\": \"https://u:abc123@h.example.com/\", \"token\": 42}]}"], 'node s.js SETTINGS={"servers":[{"url":"https://***@h.example.com/","token":"***"}]}'],
    [["node", "s.js", '[{"client_secret":"abc123"}]'], 'node s.js [{"client_secret":"***"}]'],
  ])("JSON-argumentin salaiset avaimet peitetään: %j", (argv, expected) => {
    const joined = redactArgs(argv).join(" ");
    expect(joined).toBe(expected);
    expect(joined).not.toContain("abc123");
  });

  it.each([
    [["npx", "srv", "--config", '{ "region": "eu", "port": 3000 }']],
    [["node", "s.js", '{"apiKey": null, "token": ""}']],
    [["node", "s.js", "{not json"]],
    [["node", "s.js", "[1, 2]"]],
  ])("JSON ilman salaisuuksia ja rikkinäinen JSON pysyvät ennallaan: %j", (argv) => {
    expect(redactArgs(argv)).toEqual(argv);
  });

  it("syvä JSON ei kaada peittoa, ja liian syvä osa peitetään kokonaan", () => {
    let deep = '"abc123"';
    for (let i = 0; i < 40; i++) deep = `[${deep}]`;
    const out = redactArgs(["node", "s.js", deep]).join(" ");
    expect(out).not.toContain("abc123");
  });

  it.each([5_000, 50_000])("erittäin syvä JSON (%i tasoa) ei kaada peittoa eikä vuoda avainta (fail closed)", (n) => {
    const deep = "[".repeat(n) + '{"apiKey":"abc123"}' + "]".repeat(n);
    const out = redactArgs(["npx", "srv", "--config", deep]).join(" ");
    expect(out).not.toContain("abc123");
    expect(out.startsWith("npx srv --config ")).toBe(true);
  });

  it("erittäin syvä JSON ilman salaisuuksia peitetään liian syvältä osalta eikä kaada", () => {
    const deep = "[".repeat(5_000) + "1" + "]".repeat(5_000);
    expect(() => redactArgs(["node", "s.js", deep])).not.toThrow();
  });

  it("syvä JSON =-muodossa (--config=…) ei vuoda", () => {
    const deep = "[".repeat(5_000) + '{"token":"abc123"}' + "]".repeat(5_000);
    expect(redactArgs(["npx", "srv", `--config=${deep}`]).join(" ")).not.toContain("abc123");
  });
});

describe("redactArgs: nimet, joiden viimeinen osa on key tai pat", () => {
  it.each([
    [["env", "OPENAI_KEY=sk-abc123", "node", "s.js"], "env OPENAI_KEY=*** node s.js"],
    [["env", "GITHUB_PAT=ghp_abc123", "node", "s.js"], "env GITHUB_PAT=*** node s.js"],
    [["node", "s.js", "--key", "sk-abc123"], "node s.js --key ***"],
    [["node", "s.js", "--openai-key=sk-abc123"], "node s.js --openai-key=***"],
    [["node", "s.js", "--github.pat", "ghp_abc123"], "node s.js --github.pat ***"],
    [["node", "s.js", "-H", "X-Key: sk-abc123"], "node s.js -H X-Key: ***"],
  ])("peitetään: %j", (argv, expected) => {
    const joined = redactArgs(argv).join(" ");
    expect(joined).toBe(expected);
    expect(joined).not.toContain("abc123");
  });

  it.each([
    [["node", "s.js", "--keyboard", "fi"]],
    [["node", "s.js", "--key-file", "/etc/s.pem"]],
    [["env", "MONKEY=banana", "node", "s.js"]],
    [["node", "s.js", "--path", "/srv/data"]],
    [["env", "SPATIAL=on", "node", "s.js"]],
  ])("ei osu tavalliseen nimeen: %j", (argv) => {
    expect(redactArgs(argv)).toEqual(argv);
  });
});
