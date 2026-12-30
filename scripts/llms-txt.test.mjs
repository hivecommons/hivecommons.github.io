#!/usr/bin/env node
// Static gate keeping llms.txt in step with index.html. llms.txt is the
// machine-readable summary LLM crawlers read instead of the page, and its
// prose enumerates the supported integrations and the infrastructure sponsors
// by name. Those lists are hand-copied from the integration chips on
// integrations/index.html and the infra-thanks logo row on index.html; nothing else
// notices when a chip is added, renamed or dropped while the summary keeps
// advertising the old list. The Community and Adopters sections are gated the
// same way against the Join in links, the adopters note and the How Hive works
// video link. page-meta.test.mjs only checks the links inside llms.txt. Each rule has a fixture self-test. Zero dependencies.
// Usage: node --test scripts/llms-txt.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");

const INDEX_HTML = readFileSync(join(ROOT, "index.html"), "utf8");
// #517 graduated the two stable catalogs off the front door: the project family
// cards now live on projects/index.html and the integration chips on
// integrations/index.html. llms.txt enumerates both, so the gate reads the page
// that carries each list; the sponsor, community and adopter lists stayed on
// index.html and are still read from it.
const PROJECTS_HTML = readFileSync(join(ROOT, "projects", "index.html"), "utf8");
const INTEGRATIONS_HTML = readFileSync(join(ROOT, "integrations", "index.html"), "utf8");
const LLMS_TXT = readFileSync(join(ROOT, "llms.txt"), "utf8");

// --- llms.txt parsing --------------------------------------------------------

// "A, B, C and D." / "A, B, C, and D." / "A and B." / "A." -> ["A","B","C","D"]
export function splitProseList(text) {
  return text
    .replace(/\s+/g, " ")
    .split(/,\s*(?:and\s+)?|\s+and\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

const SENTENCES = {
  workSources: /^Hive supports work sources including (.+?)\.\s*$/m,
  signIn: /^Hive supports hub sign-in providers including (.+?)\.\s*$/m,
  sourceControl: /^Hive supports source control including (.+?)\.\s*$/m,
  externalExecution: /^Hive supports external execution including (.+?)\.\s*$/m,
  agentClis: /^Hive supports agent CLIs including (.+?)\.\s*$/m,
  inference: /^Hive supports inference engines and gateways including (.+?)\.\s*$/m,
  infra: /^Thanks to (.+?) for powering Hive Commons\.\s*$/m,
};

export function parseLlmsTxt(text) {
  const out = {};
  for (const [key, re] of Object.entries(SENTENCES)) {
    const m = text.match(re);
    out[key] = m ? splitProseList(m[1]) : null;
  }
  return out;
}

// --- index.html parsing ------------------------------------------------------

function decode(s) {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

// Returns the markup of the <section> whose <h3 id="..."> heading is `headingId`.
export function sectionByHeading(html, headingId) {
  const h = html.indexOf(`id="${headingId}"`);
  if (h < 0) return null;
  const start = html.lastIndexOf("<section", h);
  const end = html.indexOf("</section>", h);
  if (start < 0 || end < 0) return null;
  return html.slice(start, end);
}

// Each chip as { name, note } where note is the trailing description span.
export function chipsIn(sectionHtml) {
  const chips = [];
  if (!sectionHtml) return chips;
  for (const li of sectionHtml.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/g)) {
    const name = li[1].match(/<span class="integration-chip">([\s\S]*?)<\/span>/);
    if (!name) continue;
    const spans = [...li[1].matchAll(/<span(?:\s[^>]*)?>([\s\S]*?)<\/span>/g)]
      .map((m) => m[1])
      .filter((s) => !/^<img\b/.test(s.trim()));
    chips.push({ name: decode(name[1]), note: decode(spans[spans.length - 1] ?? "") });
  }
  return chips;
}

export function infraLabels(html) {
  return [...html.matchAll(/<span class="infra-logo-label">([\s\S]*?)<\/span>/g)].map((m) => decode(m[1]));
}

// llms.txt's second sentence covers engines and gateways/providers only; chips
// whose note marks them as a classifier (TypeSafe's Jev) are neither.
export function inferenceChipNames(html) {
  return [...chipsIn(sectionByHeading(html, "inference-title")), ...chipsIn(sectionByHeading(html, "gateway-title"))]
    .filter((c) => !/\bclassifier\b/i.test(c.note))
    .map((c) => c.name);
}

export function agentCliChipNames(html) {
  return chipsIn(sectionByHeading(html, "agent-cli-title")).map((c) => c.name);
}

// The "Work sources and sign-in" band as two llms.txt lists. The sign-in chip
// names its providers in one chip ("A · B"), marked "sign-in" in its note.
export function workSourceBandNames(html) {
  const chips = chipsIn(sectionByHeading(html, "work-source-title"));
  const isSignIn = (c) => /\bsign-in\b/i.test(c.note);
  return {
    workSources: chips.filter((c) => !isSignIn(c)).map((c) => c.name),
    signIn: chips.filter(isSignIn).flatMap((c) => c.name.split(" · ")),
  };
}

// backend id from a chip note ("Anthropic · backend: claude" -> "claude"),
// tolerating status words around it; null when the note names none.
export function backendIdFromNote(note) {
  const m = note.match(/backend:\s*([a-z0-9][a-z0-9-]*)/i);
  return m ? m[1].toLowerCase() : null;
}

// The Agent CLIs band as { chip name: backend id }.
export function agentCliBackends(html) {
  const out = {};
  for (const chip of chipsIn(sectionByHeading(html, "agent-cli-title"))) {
    out[chip.name] = backendIdFromNote(chip.note);
  }
  return out;
}

// --- docs integrations snapshot ------------------------------------------------

// The band's inclusion rule (#498): the Agent CLIs section mirrors the agent
// CLI backends the docs integrations page lists, status word included — a
// backend the docs mark experimental or partial still gets a chip, with that
// maturity in its note (Forgejo "partial, in progress", OpenHands
// "experimental, headless-only"), because what the band omits is read as what
// Hive lacks. The page is not fetchable offline, so its agent CLI table is
// snapshotted here as name -> backend id (fetched 2026-12-22, re-cited 2026-12-23 from
// https://docs.hivecommons.dev/docs/hive/integrations). "Claude Code via
// LiteLLM" and "Goose (local)" are deployment variants of chips the band
// already lists (LiteLLM has its own chip under inference engines), not
// separate agents. When hive ships, renames or drops a backend, update this
// snapshot and the band — integrations/index.html chip, index.html JSON-LD keywords, llms.txt
// sentence — in the same change.
const DOCS_AGENT_CLIS = {
  "Claude Code": "claude",
  "GitHub Copilot CLI": "copilot",
  "OpenAI Codex CLI": "codex",
  "Goose": "goose",
  "Muse Code": "muse",
  "OpenCode": "opencode",
  "Google Antigravity CLI": "agy",
  "IBM Bob": "bob",
  "Pi": "pi",
  "Aider": "aider",
  "Kilo Code": "kilo",
  "Oh My Pi": "omp",
  "OpenHands": "openhands",
  "Gemini CLI": "gemini",
};

// Drift between the Agent CLIs band ({ name: backendId }) and the docs
// snapshot: every docs-listed agent CLI must have a chip naming the same
// backend id, and every chip must be a docs-listed backend. Returns one
// problem string per drift, so a failure names what to add or drop.
export function docsAgentCliProblems(band, snapshot) {
  const problems = [];
  for (const [name, id] of Object.entries(snapshot)) {
    if (!(name in band)) {
      problems.push(
        `docs list agent CLI ${JSON.stringify(name)} (backend: ${id}) but the Agent CLIs band has no chip for it — add it with its status word, or update the DOCS_AGENT_CLIS snapshot if the docs page changed`,
      );
    } else if (band[name] !== id) {
      problems.push(
        `Agent CLIs chip ${JSON.stringify(name)} notes backend: ${band[name]} but the docs page lists backend: ${id}`,
      );
    }
  }
  for (const name of Object.keys(band)) {
    if (!(name in snapshot)) {
      problems.push(
        `Agent CLIs chip ${JSON.stringify(name)} is not in the DOCS_AGENT_CLIS snapshot of the docs integrations page — cite the docs entry and add it to the snapshot, or drop the chip`,
      );
    } else if (!band[name]) {
      problems.push(`Agent CLIs chip ${JSON.stringify(name)} has no "backend: <id>" note for the snapshot to compare`);
    }
  }
  return problems;
}

// The same rule for the other five bands (#634), keyed by band heading id:
// chip name -> the " · " segments its note must carry (the config id the docs
// page gives, and the status word when the docs mark it partial). Fetched
// 2026-12-29 from https://docs.hivecommons.dev/docs/hive/integrations; re-cite
// when that page changes. Its related-only projects (gh-aw, Symphony,
// vibe-kanban) are not integrations, and "Isolation and secrets" has no band.
const DOCS_BANDS = {
  "work-source-title": {
    "GitHub Issues": [],
    "GitHub Projects": [],
    "Linear": [],
    "Jira Cloud": [],
    "Jira Data Center": [],
    "Spektacular run stages": [],
    "Crustify": [],
    "Wavefront": [],
    "Microsoft · GitHub · IBM · Google": [],
  },
  "source-control-title": {
    "GitHub": [],
    "GitHub Enterprise": [],
    "GitLab": ["project.forge: gitlab", "partial, in progress"],
    "Gitea": ["project.forge: gitea", "partial, in progress"],
    "Forgejo": ["project.forge: forgejo", "partial, in progress"],
  },
  "external-execution-title": {
    "Flue": ["extwork_flue"],
  },
  "inference-title": {
    "vLLM": ["backend: vllm"],
    "llm-d": ["backend: llm-d"],
    "LiteLLM": ["backend: litellm"],
    "IBM watsonx.ai": ["backend: watsonx"],
    // Not on the integrations page: cited from hive's
    // src/docs/contributor-relay.md, "Apple MLX local inference".
    "Apple MLX": [],
  },
  "gateway-title": {
    "OpenRouter": ["backend: openrouter"],
    "Custom OpenAI-compatible": ["kind: custom"],
    "Jev": ["classifier.backend: jev", "partner"],
    "Anthropic": ["backend: anthropic"],
    "OpenAI": ["backend: openai"],
    "DeepSeek": ["backend: deepseek"],
  },
};

export function docsBandProblems(heading, chips, snapshot) {
  const problems = [];
  const notes = new Map(chips.map((c) => [c.name, c.note]));
  for (const [name, required] of Object.entries(snapshot)) {
    if (!notes.has(name)) {
      problems.push(
        `#${heading}: the DOCS_BANDS snapshot lists ${JSON.stringify(name)} but the band has no chip for it — add it, or update the snapshot if the docs page changed`,
      );
      continue;
    }
    const segments = notes.get(name).split(" · ");
    for (const segment of required) {
      if (!segments.includes(segment)) {
        problems.push(`#${heading}: chip ${JSON.stringify(name)} note lacks ${JSON.stringify(segment)}`);
      }
    }
  }
  for (const name of notes.keys()) {
    if (!Object.hasOwn(snapshot, name)) {
      problems.push(
        `#${heading}: chip ${JSON.stringify(name)} is not in the DOCS_BANDS snapshot — cite the docs entry and add it, or drop the chip`,
      );
    }
  }
  return problems;
}

// --- project list -------------------------------------------------------------

// llms.txt "## Projects" bullets: "- [Name](url): blurb" -> "Name". Names drop
// a trailing parenthetical alias ("Spektacular (Spek)" -> "Spektacular") so they
// compare against the card <h3>. Links are not compared: llms.txt may point at a
// project's own site where the card points at its repo. Returns null when the
// section is absent.
export function parseLlmsProjects(text) {
  const m = text.match(/^## Projects\s*\n([\s\S]*?)(?=^## |$(?![\s\S]))/m);
  if (!m) return null;
  return [...m[1].matchAll(/^- \[([^\]]+)\]\([^)]+\)/gm)].map((b) => decode(b[1]).replace(/\s*\([^)]*\)\s*$/, ""));
}

// Project carousel card names on projects/index.html: each card's <h3> text without its
// <span class="tag"> badge, in carousel order. Anchor cards and div cards
// (buttons inside) are both read; slides without an <h3> are not projects.
export function projectCards(html) {
  const section = sectionByHeading(html, "projects") ?? html;
  const cards = [];
  for (const li of section.matchAll(/<li class="slide" data-slide>([\s\S]*?)<\/li>/g)) {
    const h3 = li[1].match(/<h3>([\s\S]*?)<\/h3>/);
    if (!h3) continue;
    cards.push(decode(h3[1].replace(/<span\b[^>]*>[\s\S]*?<\/span>/g, "")));
  }
  return cards;
}

// --- release-link gates --------------------------------------------------------

// A copied version pin drifts the moment the project ships (#495's shape); the
// catalog card and llms.txt link the project's canonical releases page instead,
// and this gate keeps the two links identical. The href of the card-link whose
// text is "Releases" on the carousel card named `name`, or null when the card
// or the link is absent.
export function releasesLinkFromHtml(html, name) {
  for (const li of html.matchAll(/<li class="slide" data-slide>([\s\S]*?)<\/li>/g)) {
    if (!new RegExp(`<h3>${name}\\b[\s\S]*?<\/h3>`).test(li[1])) continue;
    const link = li[1].match(/<a class="card-link" href="([^"]+)">Releases<\/a>/);
    return link ? decode(link[1]) : null;
  }
  return null;
}

// The releases URL llms.txt's bullet for `name` carries ("releases: <url>" or
// "current release: <url>"), or null when the bullet or the URL is absent.
export function releasesLinkFromLlms(text, name) {
  const bullet = text.match(new RegExp(`^- \\[${name}\\]\\([^)]+\\): ([^\\n]+)$`, "m"));
  if (!bullet) return null;
  const m = /[Rr]elease(?:s)?: (https:\/\/\S+?)\.?(?:\s|$)/.exec(bullet[1]);
  return m ? m[1] : null;
}

function setDiff(a, b) {
  const sb = new Set(b);
  return a.filter((x) => !sb.has(x));
}

function assertSameSet(pageNames, llmsNames, what) {
  assert.deepEqual(
    setDiff(pageNames, llmsNames),
    [],
    `${what}: on index.html but missing from llms.txt — add them to the llms.txt sentence`,
  );
  assert.deepEqual(
    setDiff(llmsNames, pageNames),
    [],
    `${what}: named in llms.txt but no matching index.html chip/label — remove or rename them in llms.txt`,
  );
}

// --- fixture self-tests ------------------------------------------------------

test("splitProseList handles Oxford and non-Oxford lists, 'and', and single items", () => {
  assert.deepEqual(splitProseList("A, B, C and D"), ["A", "B", "C", "D"]);
  assert.deepEqual(splitProseList("A, B, C, and D"), ["A", "B", "C", "D"]);
  assert.deepEqual(splitProseList("A and B"), ["A", "B"]);
  assert.deepEqual(splitProseList("Only One"), ["Only One"]);
  assert.deepEqual(splitProseList("Oh My Pi, IBM watsonx.ai and\n  Akamai (Linode)"), ["Oh My Pi", "IBM watsonx.ai", "Akamai (Linode)"]);
});

test("parseLlmsTxt extracts the enumerating sentences and reports absent ones as null", () => {
  const txt = [
    "# X",
    "Hive supports work sources including Tracker.",
    "Hive supports hub sign-in providers including Idp.",
    "Hive supports source control including Forge and Other.\nOther support is partial.",
    "Hive supports external execution including Runner.",
    "Hive supports agent CLIs including Foo CLI, Bar and Baz.",
    "Hive supports inference engines and gateways including vLLM and OpenAI.",
    "Thanks to Alpha, Beta and Gamma for powering Hive Commons.",
  ].join("\n\n");
  assert.deepEqual(parseLlmsTxt(txt), {
    workSources: ["Tracker"],
    signIn: ["Idp"],
    sourceControl: ["Forge", "Other"],
    externalExecution: ["Runner"],
    agentClis: ["Foo CLI", "Bar", "Baz"],
    inference: ["vLLM", "OpenAI"],
    infra: ["Alpha", "Beta", "Gamma"],
  });
  assert.deepEqual(parseLlmsTxt("# X\n\nNo lists here.").agentClis, null);
});

const FIXTURE_HTML = `
<section class="integration-group" aria-labelledby="agent-cli-title">
  <h3 id="agent-cli-title">Agent CLIs</h3>
  <ul class="integration-list">
    <li><a href="#"><span class="integration-logo"><img src="/a.svg" alt="A"></span><span class="integration-chip">Alpha &amp; Co</span><span>Vendor · backend: alpha</span></a></li>
    <li><a href="#"><span class="integration-chip">Beta</span><span>backend: beta</span></a></li>
  </ul>
</section>
<section class="integration-group" aria-labelledby="inference-title">
  <h3 id="inference-title">Inference engines</h3>
  <ul class="integration-list"><li><a href="#"><span class="integration-chip">Engine</span><span>backend: engine</span></a></li></ul>
</section>
<section class="integration-group" aria-labelledby="gateway-title">
  <h3 id="gateway-title">Model gateways and providers</h3>
  <ul class="integration-list">
    <li><a href="#"><span class="integration-chip">Gateway</span><span>backend: gw</span></a></li>
    <li><a href="#"><span class="integration-chip">Clf</span><span>partner · classifier.backend: clf</span></a></li>
  </ul>
</section>
<ul class="infra-logo-row">
  <li><span><span class="infra-logo-label">Host One</span><span class="infra-logo-note">n</span></span></li>
  <li><span><span class="infra-logo-label">Host Two</span><span class="infra-logo-note">n</span></span></li>
</ul>`;

test("chipsIn reads chip name and trailing note, decoding entities and skipping the logo span", () => {
  assert.deepEqual(chipsIn(sectionByHeading(FIXTURE_HTML, "agent-cli-title")), [
    { name: "Alpha & Co", note: "Vendor · backend: alpha" },
    { name: "Beta", note: "backend: beta" },
  ]);
  assert.equal(sectionByHeading(FIXTURE_HTML, "nope-title"), null);
  assert.deepEqual(chipsIn(null), []);
});

test("sectionByHeading needs an enclosing <section>; chipsIn skips chip-less items and reads a bare chip's note as empty", () => {
  // The heading id exists but no <section> opens before it: the markup moved
  // out of a section, so the gate must say "not found" rather than slice from
  // index -1 and compare against a bogus fragment.
  assert.equal(sectionByHeading('<div><h3 id="loose-title">Loose</h3></div></section>', "loose-title"), null);
  // ...and the mirror: a section opens but never closes after the heading.
  assert.equal(sectionByHeading('<section><h3 id="open-title">Open</h3>', "open-title"), null);
  // An <li> without an integration-chip span (a "more coming" placeholder, a
  // divider) is not a chip; a chip whose only span is the logo image has no
  // note, so classifier filtering sees "" instead of the chip name.
  const section = `<section>
    <ul>
      <li><em>More coming soon</em></li>
      <li><a href="#"><span class="integration-chip"><img src="/bare.svg" alt="Bare"></span></a></li>
      <li><a href="#"><span class="integration-chip">Noted</span><span>backend: noted</span></a></li>
    </ul>
  </section>`;
  assert.deepEqual(chipsIn(section), [
    { name: '<img src="/bare.svg" alt="Bare">', note: "" },
    { name: "Noted", note: "backend: noted" },
  ]);
});

test("inferenceChipNames unions engines and gateways but drops classifier chips", () => {
  assert.deepEqual(inferenceChipNames(FIXTURE_HTML), ["Engine", "Gateway"]);
});

test("backendIdFromNote reads the backend id from a chip note, past status words, and names none as null", () => {
  assert.equal(backendIdFromNote("Anthropic · backend: claude"), "claude");
  assert.equal(backendIdFromNote("Open source · backend: openhands · experimental, headless-only"), "openhands");
  assert.equal(backendIdFromNote("self-hosted or Codeberg · project.forge: forgejo · partial, in progress"), null);
  assert.equal(backendIdFromNote(""), null);
});

test("agentCliBackends reads the Agent CLIs band as chip name -> backend id", () => {
  const html = `<section><h3 id="agent-cli-title">Agent CLIs</h3><ul class="integration-list">
    <li><a href="#"><span class="integration-chip">Alpha</span><span>Vendor · backend: alpha</span></a></li>
    <li><a href="#"><span class="integration-chip">Beta</span><span>Open source · backend: beta · experimental</span></a></li>
  </ul></section>`;
  assert.deepEqual(agentCliBackends(html), { Alpha: "alpha", Beta: "beta" });
  // A page without an Agent CLIs section reads as {}.
  assert.deepEqual(agentCliBackends("<p>no band</p>"), {});
});

test("docsAgentCliProblems flags drift in every direction and stays quiet in step", () => {
  assert.deepEqual(docsAgentCliProblems({ Alpha: "alpha" }, { Alpha: "alpha" }), []);
  const msgs = docsAgentCliProblems(
    { Alpha: "alpha", Ghost: "ghost", "No Id": null },
    { Alpha: "alpha", Beta: "beta", "No Id": "noid" },
  ).join("\n");
  // Docs-listed backend with no chip (the OpenHands shape).
  assert.match(msgs, /"Beta" \(backend: beta\).*no chip for it/);
  // Chip the snapshot does not know (a band inventing a backend).
  assert.match(msgs, /"Ghost".*not in the DOCS_AGENT_CLIS snapshot/);
  // Same chip name, different backend id than the docs list.
  assert.match(msgs, /"No Id" notes backend: null but the docs page lists backend: noid/);
  // Chip present in the snapshot but with no backend id to compare.
  assert.match(msgs, /"No Id" has no "backend: <id>" note/);
  assert.equal(docsAgentCliProblems({ Alpha: "alpha" }, { Alpha: "alpha" }).length, 0);
});

test("docsBandProblems flags a missing chip, an unlisted chip and a dropped note segment", () => {
  const snapshot = { Alpha: ["backend: alpha", "partial"], Beta: [] };
  const chips = [{ name: "Alpha", note: "backend: alpha · partial" }, { name: "Beta", note: "anything" }];
  assert.deepEqual(docsBandProblems("x-title", chips, snapshot), []);
  const msgs = docsBandProblems("x-title", [{ name: "Alpha", note: "backend: alpha-2 · partial" }, { name: "Ghost", note: "" }], snapshot);
  assert.equal(msgs.length, 3);
  assert.match(msgs.join("\n"), /"Alpha" note lacks "backend: alpha"/);
  assert.match(msgs.join("\n"), /"Beta" but the band has no chip/);
  assert.match(msgs.join("\n"), /"Ghost" is not in the DOCS_BANDS snapshot/);
});

test("workSourceBandNames splits the sign-in chip's providers from the work sources", () => {
  const html = `<section><h3 id="work-source-title">W</h3><ul>
    <li><span class="integration-chip">Tracker</span><span>default work source</span></li>
    <li><span class="integration-chip">One · Two</span><span>hub sign-in providers</span></li>
  </ul></section>`;
  assert.deepEqual(workSourceBandNames(html), { workSources: ["Tracker"], signIn: ["One", "Two"] });
});

test("infraLabels reads every infra-logo-label", () => {
  assert.deepEqual(infraLabels(FIXTURE_HTML), ["Host One", "Host Two"]);
});

test("assertSameSet flags drift in either direction with an actionable message", () => {
  assert.throws(() => assertSameSet(["A", "B"], ["A"], "x"), /missing from llms\.txt/);
  assert.throws(() => assertSameSet(["A"], ["A", "Z"], "x"), /no matching index\.html/);
  assert.doesNotThrow(() => assertSameSet(["B", "A"], ["A", "B"], "x"));
});

const FIXTURE_PROJECTS_HTML = `
<section class="band band-alt" id="projects">
  <h2>The project family</h2>
  <ul class="track" data-car-track>
    <li class="slide" data-slide>
      <div class="card">
        <h3>Alpha <span class="tag">flagship</span></h3>
        <div class="card-actions">
          <a class="btn btn-primary btn-sm" href="https://alpha.example/start">Start →</a>
          <a class="card-link" href="https://github.com/x/alpha">Source</a>
        </div>
      </div>
    </li>
    <li class="slide" data-slide>
      <a class="card" href="https://beta.example">
        <h3>Beta <span class="tag tag-new">B for short</span></h3>
        <span class="card-link">beta.example</span>
      </a>
    </li>
    <li class="slide" data-slide><div class="card"><p>no heading, not a project</p></div></li>
  </ul>
</section>
<ul><li class="slide" data-slide><a class="card" href="https://other.example"><h3>Other carousel</h3></a></li></ul>`;

test("parseLlmsProjects reads one name per bullet, strips the alias, stops at the next heading and reports a missing section as null", () => {
  const txt = [
    "# X",
    "## Projects",
    "",
    "- [Alpha](https://github.com/x/alpha): blurb. Docs: https://alpha.example",
    "- [Beta (B)](https://beta.example): blurb (with parens) inside.",
    "",
    "## Next section",
    "",
    "- [Not a project](https://nope.example)",
  ].join("\n");
  assert.deepEqual(parseLlmsProjects(txt), ["Alpha", "Beta"]);
  assert.equal(parseLlmsProjects("# X\n\nNo projects."), null);
  assert.deepEqual(parseLlmsProjects("## Projects\n\n- [Last](https://last.example): at EOF"), ["Last"]);
});

test("projectCards reads each carousel card's badge-free name from anchor and div cards alike, skipping heading-less slides and other carousels", () => {
  assert.deepEqual(projectCards(FIXTURE_PROJECTS_HTML), ["Alpha", "Beta"]);
  // Without a #projects section the whole document is scanned.
  assert.deepEqual(projectCards('<li class="slide" data-slide><a class="card" href="/u"><h3>Solo</h3></a></li>'), ["Solo"]);
  assert.deepEqual(projectCards("<p>nothing</p>"), []);
});

test("fixture: releasesLinkFromHtml reads the Releases card-link of the named card, or null when absent", () => {
  const cards = `<ul><li class="slide" data-slide><div class="card"><h3>Crux</h3><div class="card-actions">
  <a class="card-link" href="https://github.com/hivecommons/crux">Source</a>
  <a class="card-link" href="https://github.com/hivecommons/crux/releases">Releases</a></div></div></li>
  <li class="slide" data-slide><a class="card" href="https://x.example"><h3>hotshot</h3><span class="card-link">x.example</span></a></li></ul>`;
  assert.equal(releasesLinkFromHtml(cards, "Crux"), "https://github.com/hivecommons/crux/releases");
  assert.equal(releasesLinkFromHtml(cards, "hotshot"), null, "a card without a Releases link is null, not its card href");
  assert.equal(releasesLinkFromHtml(cards, "pluk"), null, "a name with no card is null");
  assert.equal(releasesLinkFromHtml("<p>nothing</p>", "Crux"), null);
});

test("fixture: releasesLinkFromLlms reads the bullet's release URL or returns null when absent", () => {
  assert.equal(releasesLinkFromLlms("- [Crux](https://github.com/hivecommons/crux): Early software; current release: https://github.com/hivecommons/crux/releases. Docs: https://x", "Crux"), "https://github.com/hivecommons/crux/releases");
  assert.equal(releasesLinkFromLlms("- [buzzsaw](https://github.com/hivecommons/buzzsaw): CI maximizer. Releases: https://github.com/hivecommons/buzzsaw/releases.", "buzzsaw"), "https://github.com/hivecommons/buzzsaw/releases");
  assert.equal(releasesLinkFromLlms("- [Other](https://github.com/hivecommons/other): No URL here.", "Other"), null);
  assert.equal(releasesLinkFromLlms("- [Crux](https://github.com/hivecommons/crux): Latest release v0.2.0 (early software).", "Crux"), null, "a pinned version is not a releases URL");
  assert.equal(releasesLinkFromLlms("", "Crux"), null);
});

// --- live checks -------------------------------------------------------------

const live = parseLlmsTxt(LLMS_TXT);

test("llms.txt still carries the enumerating sentences the gate relies on", () => {
  for (const [key, names] of Object.entries(live)) {
    assert.ok(names, `llms.txt lost the "${key}" sentence (pattern ${SENTENCES[key]}) — restore it or update this gate`);
    assert.ok(names.length > 0, `llms.txt "${key}" sentence names nothing`);
    assert.equal(new Set(names).size, names.length, `llms.txt "${key}" sentence repeats a name: ${names.join(", ")}`);
  }
});

test("integrations/index.html integration groups the gate reads are present and non-empty", () => {
  assert.ok(agentCliChipNames(INTEGRATIONS_HTML).length > 0, "no chips under #agent-cli-title");
  assert.ok(chipsIn(sectionByHeading(INTEGRATIONS_HTML, "inference-title")).length > 0, "no chips under #inference-title");
  assert.ok(chipsIn(sectionByHeading(INTEGRATIONS_HTML, "gateway-title")).length > 0, "no chips under #gateway-title");
  assert.ok(infraLabels(INDEX_HTML).length > 0, "no .infra-logo-label elements");
});

test("the Agent CLIs band mirrors the docs integrations page snapshot, backend ids included", () => {
  const band = agentCliBackends(INTEGRATIONS_HTML);
  assert.ok(Object.keys(band).length > 0, "no chips under #agent-cli-title");
  const problems = docsAgentCliProblems(band, DOCS_AGENT_CLIS);
  assert.deepEqual(problems, [], problems.join("\n"));
});

test("the other integration bands mirror the docs integrations page snapshot", () => {
  const problems = Object.entries(DOCS_BANDS).flatMap(([heading, snapshot]) =>
    docsBandProblems(heading, chipsIn(sectionByHeading(INTEGRATIONS_HTML, heading)), snapshot),
  );
  assert.deepEqual(problems, [], problems.join("\n"));
});

test("llms.txt work source, sign-in, source control and external execution lists match their chips", () => {
  const chipNames = (heading) => chipsIn(sectionByHeading(INTEGRATIONS_HTML, heading)).map((c) => c.name);
  const { workSources, signIn } = workSourceBandNames(INTEGRATIONS_HTML);
  assertSameSet(workSources, live.workSources ?? [], "work sources");
  assertSameSet(signIn, live.signIn ?? [], "sign-in providers");
  assertSameSet(chipNames("source-control-title"), live.sourceControl ?? [], "source control");
  assertSameSet(chipNames("external-execution-title"), live.externalExecution ?? [], "external execution");
});

test("llms.txt agent CLI list matches the Agent CLIs chips on integrations/index.html", () => {
  assertSameSet(agentCliChipNames(INTEGRATIONS_HTML), live.agentClis ?? [], "agent CLIs");
});

test("llms.txt inference engines/gateways list matches the engine and gateway chips on integrations/index.html", () => {
  assertSameSet(inferenceChipNames(INTEGRATIONS_HTML), live.inference ?? [], "inference engines and gateways");
});

test("llms.txt infrastructure thanks match the infra-thanks logo labels on index.html", () => {
  assertSameSet(infraLabels(INDEX_HTML), live.infra ?? [], "infrastructure sponsors");
});

test("llms.txt points at the same 'See all integrations' docs URL as index.html", () => {
  const m = INDEX_HTML.match(/<a class="inline-link" href="([^"]+)">See all integrations/);
  assert.ok(m, "index.html lost its 'See all integrations' link");
  assert.ok(LLMS_TXT.includes(m[1]), `llms.txt does not reference ${m[1]}`);
});

test("llms.txt names every project the home page lists as a Hive Commons product", () => {
  // Spektacular is the only non-Hive product llms.txt describes today; keep the
  // crawler summary honest if the home page stops (or starts) calling it Spek.
  assert.match(INDEX_HTML, /Spektacular/);
  assert.match(LLMS_TXT, /Spektacular \(Spek\)/);
});

test("llms.txt Projects list names the project carousel cards on projects/index.html, in the same order", () => {
  const cards = projectCards(PROJECTS_HTML);
  assert.ok(cards.length > 0, "no project cards under #projects");
  const projects = parseLlmsProjects(LLMS_TXT);
  assert.ok(projects, "llms.txt lost its '## Projects' section — restore it or update this gate");
  assert.deepEqual(
    projects,
    cards,
    "llms.txt '## Projects' must list the same projects as the projects/index.html carousel, in carousel order",
  );
});

test("the projects catalog links canonical releases pages instead of pinning versions, and llms.txt links the same URLs", () => {
  // #495's drift class: a version number copied onto a marketing page rots the
  // day the project ships. The catalog card and the llms.txt bullet each link
  // the project's canonical releases page — a link cannot drift.
  assert.doesNotMatch(PROJECTS_HTML, /<span class="tag[^"]*">v\d+\.\d+\.\d+<\/span>/, "projects/index.html pins a release version on a card — link the canonical releases page instead of copying the fact");
  for (const name of ["Crux", "buzzsaw"]) {
    const pageLink = releasesLinkFromHtml(PROJECTS_HTML, name);
    const llmsLink = releasesLinkFromLlms(LLMS_TXT, name);
    assert.ok(pageLink, `projects/index.html ${name} card has no Releases link`);
    assert.ok(llmsLink, `llms.txt ${name} bullet carries no releases URL`);
    assert.match(pageLink, /^https:\/\/github\.com\/hivecommons\/[a-z-]+\/releases$/, `${name}: ${pageLink} is not the project's canonical GitHub releases URL`);
    assert.equal(pageLink, llmsLink, `${name}: projects/index.html links ${pageLink} but llms.txt links ${llmsLink} — keep them in sync`);
  }
});


// promptargs README (npm @hivecommons/promptargs 0.10.0): "Works as a CLI ...
// and as a skill ... in Claude Code, Copilot, Codex, Gemini CLI, Goose, and Bob."
const PROMPTARGS_HOSTS = ["Claude Code", "Copilot", "Codex", "Gemini CLI", "Goose", "Bob"];

test("promptargs card, JSON-LD featureList and llms.txt bullet name every released skill host", () => {
  const card = PROJECTS_HTML.match(/<h3>promptargs<\/h3>\s*<p>([^<]+)<\/p>/);
  const feature = INDEX_HTML.match(/"Works as a CLI and as a skill in ([^"]+)"/);
  const bullet = LLMS_TXT.match(/^- \[promptargs\]\([^)]+\): (.+)$/m);
  const surfaces = { "projects/index.html card": card, "index.html JSON-LD featureList": feature, "llms.txt Projects bullet": bullet };
  for (const [where, m] of Object.entries(surfaces)) {
    assert.ok(m, `${where}: promptargs entry not found`);
    for (const host of PROMPTARGS_HOSTS) {
      assert.ok(m[1].includes(host), `${where} omits promptargs skill host ${host}`);
    }
  }
});

// hotshot README (v0.2.0): "Built for AI coding assistants like Claude Code,
// GitHub Copilot CLI, aider, OpenCode, and Gemini CLI"; CHANGELOG [0.2.0] adds
// `brew install hivecommons/hive/hotshot` via the hivecommons/homebrew-hive tap.
const HOTSHOT_CLIS = ["Claude Code", "GitHub Copilot CLI", "aider", "OpenCode", "Gemini CLI"];

test("hotshot JSON-LD featureList names every released target CLI and the Homebrew install", () => {
  const feature = INDEX_HTML.match(/"Built for AI coding assistants that accept image paths as input, such as ([^"]+)"/);
  assert.ok(feature, "index.html JSON-LD: hotshot CLI featureList item not found");
  for (const cli of HOTSHOT_CLIS) {
    assert.ok(feature[1].includes(cli), `hotshot JSON-LD featureList omits target CLI ${cli}`);
  }
  assert.ok(
    INDEX_HTML.includes('"Installs with Homebrew (brew install hivecommons/hive/hotshot)."'),
    "hotshot JSON-LD featureList omits the Homebrew install",
  );
});

// --- community and adopters ----------------------------------------------------

const SITE_ORIGIN = "https://hivecommons.dev";

// Returns the markdown of an llms.txt "## <heading>" section, or null.
export function llmsSection(text, heading) {
  const m = text.match(new RegExp(`^## ${heading}\\s*\\n([\\s\\S]*?)(?=^## |$(?![\\s\\S]))`, "m"));
  return m ? m[1] : null;
}

// The "Join in" link targets on index.html, site-relative ones made absolute.
export function communityLinks(html) {
  const start = html.indexOf('<div class="community-links">');
  if (start < 0) return [];
  const block = html.slice(start, html.indexOf("</ul>", start));
  return [...block.matchAll(/<a href="([^"]+)"/g)].map((m) => {
    const href = decode(m[1]);
    return href.startsWith("/") ? SITE_ORIGIN + href : href;
  });
}

// Markdown link targets of the llms.txt "## Community" list, or [] when the
// section is absent.
export function communityLinksInLlms(text) {
  const section = llmsSection(text, "Community");
  return section ? [...section.matchAll(/^- \[[^\]]*\]\(([^)\s]+)\)/gm)].map((m) => m[1]) : [];
}

// "A, B, and C run Hive in production." from the adopters note -> ["A","B","C"].
export function productionAdopters(html) {
  const m = html.match(/<p class="adopters-note">([^<]+?) run Hive in production\./);
  return m ? splitProseList(decode(m[1])) : [];
}

const FIXTURE_COMMUNITY_HTML = `
<div class="community-links"><h3>Join in</h3><ul>
<li><a href="/join"><svg></svg>Join the mailing list</a></li>
<li><a href="https://docs.example/?a=1&amp;b=2"><svg></svg>Docs</a></li>
</ul></div><ul><li><a href="/elsewhere">Not community</a></li></ul>
<p class="adopters-note">Org A, Org B, and Org C run Hive in production. The others are pre-production.</p>`;

test("fixture: communityLinks reads only the Join in list and makes site-relative links absolute", () => {
  assert.deepEqual(communityLinks(FIXTURE_COMMUNITY_HTML), [`${SITE_ORIGIN}/join`, "https://docs.example/?a=1&b=2"]);
  assert.deepEqual(communityLinks("<p>no list</p>"), []);
});

test("fixture: productionAdopters reads the production names from the adopters note", () => {
  assert.deepEqual(productionAdopters(FIXTURE_COMMUNITY_HTML), ["Org A", "Org B", "Org C"]);
  assert.deepEqual(productionAdopters("<p>none</p>"), []);
});

test("fixture: llmsSection stops at the next heading and reports a missing section as null", () => {
  const text = "# T\n\n## Community\n\n- [A](https://a)\n\n## Other\n\n- [B](https://b)\n";
  assert.equal(llmsSection(text, "Community"), "- [A](https://a)\n\n");
  assert.equal(llmsSection(text, "Adopters"), null);
});

test("fixture: communityLinksInLlms reads only the Community list targets and is empty without the section", () => {
  const text = "# T\n\n## Community\n\n- [A](https://a)\n- [B, c](https://b/?x=1&y=2)\nprose [ignored](https://p)\n\n## Other\n\n- [C](https://c)\n";
  assert.deepEqual(communityLinksInLlms(text), ["https://a", "https://b/?x=1&y=2"]);
  assert.deepEqual(communityLinksInLlms("# T\n\n## Other\n\n- [C](https://c)\n"), []);
});

test("llms.txt Community section lists exactly the Join in links on index.html", () => {
  const links = communityLinks(INDEX_HTML);
  assert.ok(links.length > 0, "index.html lost its Join in community links");
  assert.ok(llmsSection(LLMS_TXT, "Community"), "llms.txt lost its '## Community' section — restore it or update this gate");
  assertSameSet(links, communityLinksInLlms(LLMS_TXT), "community links");
});

test("llms.txt Adopters section names the production adopters and links ADOPTERS.md and the How Hive works video", () => {
  const section = llmsSection(LLMS_TXT, "Adopters");
  assert.ok(section, "llms.txt lost its '## Adopters' section — restore it or update this gate");
  const names = productionAdopters(INDEX_HTML);
  assert.ok(names.length > 0, "index.html adopters note no longer names its production adopters");
  for (const name of names) {
    assert.ok(section.includes(name), `llms.txt '## Adopters' omits production adopter ${name}`);
  }
  const adopters = INDEX_HTML.match(/<p class="adopters-note">[\s\S]*?<a href="([^"]+ADOPTERS\.md)">/);
  assert.ok(adopters, "index.html adopters note lost its ADOPTERS.md link");
  assert.ok(section.includes(adopters[1]), `llms.txt '## Adopters' omits ${adopters[1]}`);
  const video = INDEX_HTML.match(/<a class="inline-link" href="([^"]+)">Prefer to watch\? See how Hive works/);
  assert.ok(video, "index.html lost its How Hive works video link");
  assert.ok(section.includes(video[1]), `llms.txt '## Adopters' omits the How Hive works video ${video[1]}`);
});

// --- completeness contract (#507) ---------------------------------------------
//
// The gates above keep llms.txt's lists in step with index.html, but none of
// them required any key positioning fact to be present at all: the CNCF
// Sandbox status, the ACMM maturity model, the hosted offering and pointers
// to the canonical surfaces each went missing for long stretches because
// curation was item-driven — whatever no issue named stayed absent. This is
// the named floor instead: the facts the crawler-facing summary must always
// carry, each with the reason it earns its place.

// Facts asserted by pattern: every pattern must match somewhere in llms.txt.
export const REQUIRED_FACTS = [
  {
    name: "CNCF Sandbox status",
    why: "the homepage community band states it; for the crawler audience it is the org's strongest trust signal",
    patterns: [/CNCF Sandbox/],
  },
  {
    name: "ACMM, the AI Codebase Maturity Model",
    why: "the homepage 'What Hive does' band presents the six-level maturity model as the core of Hive's governance claim",
    patterns: [/ACMM/, /AI Codebase Maturity Model/],
  },
  {
    name: "the hosted offering",
    why: "the homepage's primary CTA is 'Request a Hive' — the summary must say a hosted Hive exists, not only name the projects",
    patterns: [/hosted Hive/i],
  },
];

// Every fact pattern llms.txt fails to carry, as "name: why (expected
// pattern)" strings — empty when the contract is met.
export function missingFacts(text, facts = REQUIRED_FACTS) {
  const missing = [];
  for (const fact of facts) {
    for (const pattern of fact.patterns) {
      if (!pattern.test(text)) missing.push(`${fact.name}: ${fact.why} (expected ${pattern})`);
    }
  }
  return missing;
}

// The decoded, absolutized href of the first anchor whose full markup matches
// `re` — the tie between llms.txt's surface pointers and the links the home
// page actually carries, so a renamed or moved page drags the summary with it.
export function anchorHref(html, re) {
  for (const m of html.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)) {
    if (re.test(m[0])) {
      const href = decode(m[1]);
      return href.startsWith("/") ? SITE_ORIGIN + href : href;
    }
  }
  return null;
}

// The canonical surfaces the summary must point at, each tied to the anchor
// that carries it on index.html (the primary CTA among them: the get-started
// URL must be the one the home page's button actually points at).
export const SURFACE_ANCHORS = [
  { surface: "documentation", anchor: />Docs<\/a>/ },
  { surface: "live benchmarks", anchor: />Benchmarks<\/a>/ },
  { surface: "contributor stories", anchor: />Stories<\/a>/ },
  { surface: "software factory walkthrough", anchor: />Open full screen/ },
  { surface: "hosted Hive request (primary CTA)", anchor: />Request a Hive/ },
  { surface: "code contribution guide", anchor: />Contribute to Hive<\/a>/ },
];

test("fixture: anchorHref returns the first matching anchor's decoded, absolutized href", () => {
  const html = `<nav><a href="/docs">Docs</a> <a href="https://x.test/a?b=1&amp;c=2">X</a></nav><a href="/later">Docs</a>`;
  assert.equal(anchorHref(html, />Docs<\/a>/), `${SITE_ORIGIN}/docs`);
  assert.equal(anchorHref(html, />X<\/a>/), "https://x.test/a?b=1&c=2");
  assert.equal(anchorHref(html, />Nope/), null);
  assert.equal(anchorHref("<p>no anchors</p>", />Docs<\/a>/), null);
});

test("fixture: missingFacts lists every unmet pattern with the fact's why, and none when met", () => {
  const facts = [{ name: "F", why: "because", patterns: [/a/, /b/] }];
  assert.deepEqual(missingFacts("a b", facts), []);
  assert.deepEqual(missingFacts("a", facts), ["F: because (expected /b/)"]);
  assert.deepEqual(missingFacts("", facts), ["F: because (expected /a/)", "F: because (expected /b/)"]);
});

test("llms.txt carries every fact the completeness contract names", () => {
  assert.deepEqual(missingFacts(LLMS_TXT), []);
});

test("llms.txt points at every canonical surface the home page carries", () => {
  for (const { surface, anchor } of SURFACE_ANCHORS) {
    const url = anchorHref(INDEX_HTML, anchor);
    assert.ok(url, `index.html lost its ${surface} anchor (${anchor}) — update this contract`);
    assert.ok(LLMS_TXT.includes(url), `llms.txt does not point at the ${surface} (${url}) — add it`);
  }
});
