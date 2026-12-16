/**
 * Converts a Content Cucumber landing-page JSON file into clean Markdown
 * for AI crawlers / LLMs.
 *
 * The source JSON has two shape families:
 *   A) { seo, form, sections: [{ type, data, variant }] }
 *   B) { seo, hero, proof_bar, sections: [{ id, title, content[] }], faq, cta }
 *
 * For an LLM mirror we want content fidelity, not layout fidelity. This is a
 * recursive, field-aware extractor: known structured blocks (FAQ, stats,
 * comparison tables, steps) get explicit formatting; everything else flows
 * through a generic renderer that emits headings, paragraphs and lists.
 */

export interface PageDoc {
  slug: string;
  title: string;
  description: string;
  canonical: string;
  markdown: string;
}

const MAIN_SITE = "https://contentcucumber.com";

/** Normalized page H1, so the first section doesn't repeat the title. */
let pageH1 = "";
const norm = (s: string) =>
  s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** Strip HTML to clean text, preserving emphasis as Markdown. */
function htmlToText(input: unknown): string {
  if (input == null) return "";
  let s = String(input);
  s = s.replace(/<br\s*\/?>/gi, " ");
  s = s.replace(/<\/(p|div|li|h[1-6])>/gi, "\n");
  s = s.replace(/<(strong|b)>/gi, "**").replace(/<\/(strong|b)>/gi, "**");
  s = s.replace(/<(em|i)>/gi, "*").replace(/<\/(em|i)>/gi, "*");
  s = s.replace(/<a [^>]*href=["']([^"']+)["'][^>]*>(.*?)<\/a>/gi, "[$2]($1)");
  s = s.replace(/<[^>]+>/g, "");
  const named: Record<string, string> = {
    amp: "&",
    nbsp: " ",
    quot: '"',
    apos: "'",
    lt: "<",
    gt: ">",
    rarr: "→",
    larr: "←",
    hellip: "…",
    mdash: "—",
    ndash: "–",
    rsquo: "’",
    lsquo: "‘",
    rdquo: "”",
    ldquo: "“",
    trade: "™",
    reg: "®",
    copy: "©",
    deg: "°",
    times: "×",
    check: "✓",
  };
  s = s.replace(/&([a-zA-Z][a-zA-Z0-9]+);/g, (m, name) => named[name] ?? m);
  s = s.replace(/&#x([0-9a-fA-F]+);/g, (_m, h) =>
    String.fromCodePoint(parseInt(h, 16))
  );
  s = s.replace(/&#(\d+);/g, (_m, d) => String.fromCodePoint(parseInt(d, 10)));
  // Any leftover unknown entity: drop it rather than leak raw markup.
  s = s.replace(/&[a-zA-Z0-9#]+;/g, "");
  s = s.replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  return s;
}

function asArray<T>(v: T | T[] | undefined | null): T[] {
  if (v == null) return [];
  return Array.isArray(v) ? v : [v];
}

function pushParagraphs(out: string[], v: unknown): void {
  for (const p of asArray(v as any)) {
    // A "paragraph" can be a structured block, not just a string
    // (e.g. a boxed callout: { boxed, sections: [{ label, text }] }).
    // Stringifying that yields "[object Object]" and silently drops the
    // content — render it instead.
    if (p && typeof p === "object") {
      const obj = p as any;
      if (Array.isArray(obj.sections)) {
        for (const s of obj.sections) {
          const label = htmlToText(s?.label || s?.title);
          const text = htmlToText(s?.text || s?.content || s?.description);
          if (label && text) out.push(`> **${label}** — ${text}`, "");
          else if (text) out.push(`> ${text}`, "");
          else if (label) out.push(`> **${label}**`, "");
        }
        continue;
      }
      // Unknown object shape: hand to the item renderer rather than
      // leaking "[object Object]".
      renderItems(out, [obj]);
      continue;
    }
    const t = htmlToText(p);
    if (t) out.push(t, "");
  }
}

/** Render a list of feature/item objects ({title,description} etc.). */
function renderItems(out: string[], items: any[]): void {
  for (const it of items) {
    if (it == null) continue;
    if (typeof it === "string") {
      const t = htmlToText(it);
      if (t) out.push(`- ${t}`);
      continue;
    }
    // FAQ pair
    if (it.question || it.answer) {
      const q = htmlToText(it.question);
      const a = htmlToText(it.answer);
      if (q) out.push(`### ${q}`, "");
      if (a) out.push(a, "");
      continue;
    }
    // stat / proof-bar entry
    if ((it.number || it.stat || it.value) && it.label) {
      out.push(`- **${htmlToText(it.number || it.stat || it.value)}** — ${htmlToText(it.label)}`);
      continue;
    }
    const heading = it.title || it.name || it.heading || it.label || it.eyebrow;
    const body =
      it.description || it.content || it.text || it.body || it.answer || it.paragraph;
    if (heading) out.push(`#### ${htmlToText(heading)}`, "");
    if (body) pushParagraphs(out, body);
    // nested features / bullets
    for (const key of ["features", "bullets", "points", "items", "list"]) {
      if (Array.isArray(it[key])) {
        for (const b of it[key]) {
          const t = htmlToText(typeof b === "string" ? b : b?.text || b?.title);
          if (t) out.push(`- ${t}`);
        }
        out.push("");
      }
    }
    if (it.price) out.push(`*Price: ${htmlToText(it.price)}*`, "");
  }
  if (out[out.length - 1] !== "") out.push("");
}

/** Render a comparison table block to a Markdown table when possible. */
function renderComparison(out: string[], data: any): void {
  const rows: any[] = data.rows || data.items || data.comparison || [];
  if (!Array.isArray(rows) || rows.length === 0) {
    renderGeneric(out, data);
    return;
  }
  const cols = data.columns || data.headers;
  if (Array.isArray(cols) && cols.length) {
    out.push(`| ${cols.map((c: any) => htmlToText(c.label || c)).join(" | ")} |`);
    out.push(`| ${cols.map(() => "---").join(" | ")} |`);
    for (const r of rows) {
      const cells = Array.isArray(r) ? r : r.cells || Object.values(r);
      out.push(`| ${cells.map((c: any) => htmlToText(c)).join(" | ")} |`);
    }
    out.push("");
  } else {
    renderItems(out, rows);
  }
}

/** Generic recursive renderer for any object/section data. */
function renderGeneric(out: string[], data: any): void {
  if (data == null) return;
  if (typeof data === "string") {
    pushParagraphs(out, data);
    return;
  }
  if (Array.isArray(data)) {
    renderItems(out, data);
    return;
  }
  const eyebrow = data.eyebrow ? htmlToText(data.eyebrow) : "";
  const title = data.title || data.heading || data.headline || data.name;
  const subtitle = data.subtitle || data.subheading || data.lede || data.intro;
  if (title && norm(htmlToText(title)) !== pageH1) {
    out.push(`## ${htmlToText(title)}${eyebrow ? ` (${eyebrow})` : ""}`, "");
  }
  if (subtitle) pushParagraphs(out, subtitle);
  pushParagraphs(out, data.paragraphs);
  pushParagraphs(out, data.content);
  pushParagraphs(out, data.text);
  pushParagraphs(out, data.body);
  pushParagraphs(out, data.answer);

  for (const key of [
    "items",
    "features",
    "steps",
    "cards",
    "services",
    "bundles",
    "challenges",
    "outcomes",
    "reviews",
    "testimonials",
    "stats",
    "list",
    "points",
    "columns",
  ]) {
    if (Array.isArray(data[key]) && data[key].length) {
      renderItems(out, data[key]);
    }
  }

  // CTA link
  const linkUrl = data.link_url || data.button_url || data.cta_url || data.url;
  const linkText = data.link_text || data.button_text || data.cta_text;
  if (linkUrl && linkText) {
    out.push(`[${htmlToText(linkText)}](${linkUrl})`, "");
  }
}

function renderSection(out: string[], type: string, data: any, variant?: string): void {
  switch (type) {
    case "faq": {
      out.push(`## ${htmlToText(data?.title) || "Frequently Asked Questions"}`, "");
      renderItems(out, data?.items || data?.questions || asArray(data));
      break;
    }
    case "proof-bar":
    case "proof_bar": {
      out.push("## By the Numbers", "");
      renderItems(out, asArray(data));
      break;
    }
    case "comparison-table":
    case "comparison-grid": {
      out.push(`## ${htmlToText(data?.title) || "Comparison"}`, "");
      renderComparison(out, data);
      break;
    }
    case "how-it-works": {
      out.push(`## ${htmlToText(data?.title) || "How It Works"}`, "");
      renderGeneric(out, data);
      break;
    }
    default:
      renderGeneric(out, data);
  }
}

export function pageToMarkdown(raw: any, slug: string): PageDoc {
  const seo = raw.seo || {};
  const title =
    htmlToText(seo.title) ||
    htmlToText(raw.hero?.title) ||
    htmlToText(raw.sections?.[0]?.data?.title) ||
    (slug === "" || slug === "homepage"
      ? "Content Cucumber — Human-Powered Content Marketing"
      : slug);
  pageH1 = norm(title);
  const description = htmlToText(seo.meta_description || seo.og_description || "");
  // seo.canonical_path lets a nested page (e.g. /research/<stem>/, or the
  // /services/email-marketing/* children) declare its real URL. Without it the
  // mirror assumed every page lived at the site root, which sent LLMs to 404s.
  const declared = typeof seo.canonical_path === "string" ? seo.canonical_path.trim() : "";
  const canonicalPath = declared
    ? (declared.startsWith("/") ? declared : `/${declared}`).replace(/\/?$/, "/")
    : slug === "" || slug === "homepage" ? "/" : `/${slug}/`;
  const canonical = `${MAIN_SITE}${canonicalPath}`;

  const out: string[] = [];
  out.push(`# ${title}`, "");
  if (description) out.push(`> ${description}`, "");
  out.push(`*Source: [${canonical}](${canonical})*`, "");
  // Guide pages carry an author byline and an Updated stamp (E-E-A-T signals
  // answer engines read); surface them next to the source line.
  if (raw.meta && (raw.meta.author || raw.meta.updated)) {
    const by = raw.meta.author ? `By ${htmlToText(raw.meta.author)}${raw.meta.author_title ? `, ${htmlToText(raw.meta.author_title)}` : ""}` : "";
    const upd = raw.meta.updated ? `Updated ${htmlToText(raw.meta.updated)}` : "";
    out.push(`*${[by, upd].filter(Boolean).join(". ")}*`, "");
  }
  out.push("---", "");

  // Family B: top-level hero
  if (raw.hero) {
    const h = raw.hero;
    if (h.eyebrow) out.push(`**${htmlToText(h.eyebrow)}**`, "");
    if (h.subtitle) pushParagraphs(out, h.subtitle);
    pushParagraphs(out, h.paragraphs);
  }
  // Guide sidebar with a plain button_url (no form) is a real link worth
  // keeping in the Markdown, e.g. the direct PDF download on the research twins.
  if (raw.sidebar && raw.sidebar.button_url && !raw.sidebar.form_id) {
    const label = htmlToText(raw.sidebar.button_text) || "Read more";
    out.push(`[${label}](${raw.sidebar.button_url})`, "");
  }
  if (raw.proof_bar) renderSection(out, "proof-bar", raw.proof_bar);

  // sections[]
  for (const s of raw.sections || []) {
    if (s == null) continue;
    if (s.type) {
      renderSection(out, s.type, s.data ?? s, s.variant);
    } else if (s.title || s.content) {
      // typeless content block (Family B pillar pages)
      if (s.title) out.push(`## ${htmlToText(s.title)}`, "");
      pushParagraphs(out, s.content);
      if (s.link_url && s.link_text) {
        out.push(`[${htmlToText(s.link_text)}](${s.link_url})`, "");
      }
    } else {
      renderGeneric(out, s);
    }
  }

  // Family B trailing blocks
  if (raw.faq) renderSection(out, "faq", raw.faq);
  for (const ctaKey of ["cta", "bottom_cta"]) {
    if (raw[ctaKey]) {
      const c = raw[ctaKey];
      if (c.title || c.heading) out.push(`## ${htmlToText(c.title || c.heading)}`, "");
      pushParagraphs(out, c.paragraphs || c.text || c.subtitle);
    }
  }

  const markdown =
    out
      .join("\n")
      // Absolutize root-relative internal links so LLMs that follow them
      // land on real content on the canonical site, not a mirror 404.
      .replace(/\]\(\/(?!\/)/g, `](${MAIN_SITE}/`)
      .replace(/\n{3,}/g, "\n\n")
      .trim() + "\n";

  return { slug, title, description, canonical, markdown };
}

/**
 * A research library item (cc_research on contentcucumber.com) as Markdown.
 *
 * The source is the item's seed JSON, the same file the WordPress importer
 * reads, vendored into src/data/research/. Its body is a small, known subset
 * of HTML (p, h2, h3, ul/li, strong, em, a), so the conversion is direct.
 * Canonical is /research/<slug>/. A newsletter issue carries source_url, the
 * article the summary is based on, and that link is kept.
 */
function researchHtmlToMarkdown(html: string): string {
  return String(html || "")
    .replace(/<h2[^>]*>([\s\S]*?)<\/h2>/gi, (_m, t) => `\n## ${htmlToText(t)}\n\n`)
    .replace(/<h3[^>]*>([\s\S]*?)<\/h3>/gi, (_m, t) => `\n### ${htmlToText(t)}\n\n`)
    .replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (_m, t) => `- ${inlineMd(t)}\n`)
    .replace(/<\/?(ul|ol)[^>]*>/gi, "\n")
    .replace(/<p[^>]*>([\s\S]*?)<\/p>/gi, (_m, t) => `${inlineMd(t)}\n\n`)
    .replace(/<[^>]+>/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function inlineMd(html: string): string {
  const marked = String(html || "")
    .replace(/<(strong|b)>([\s\S]*?)<\/\1>/gi, (_m, _t, t) => `**${htmlToText(t)}**`)
    .replace(/<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (_m, href, t) => `[${htmlToText(t)}](${href})`);
  return htmlToText(marked);
}

export function researchToMarkdown(raw: any): PageDoc {
  const slug = String(raw.slug || "");
  const title = htmlToText(raw.title) || slug;
  const description = htmlToText(raw.seo_description || raw.excerpt || "");
  const canonical = `${MAIN_SITE}/research/${slug}/`;

  const out: string[] = [];
  out.push(`# ${title}`, "");
  if (description) out.push(`> ${description}`, "");
  out.push(`*Source: [${canonical}](${canonical})*`, "");
  const authors = Array.isArray(raw.authors)
    ? raw.authors.filter((a: any) => a && a.name).map((a: any) => `${htmlToText(a.name)}${a.title ? `, ${htmlToText(a.title)}` : ""}`)
    : [];
  const bits = [
    authors.length ? `By ${authors.join("; ")}` : "",
    raw.edition ? htmlToText(raw.edition) : "",
    raw.date_published ? `Published ${htmlToText(raw.date_published)}` : "",
  ].filter(Boolean);
  if (bits.length) out.push(`*${bits.join(". ")}*`, "");
  out.push("---", "");
  // The generated newsletter seeds open their body with the same summary.
  const summary = htmlToText(raw.aeo_summary || "");
  if (summary && !htmlToText(raw.content || "").startsWith(summary)) out.push(summary, "");
  if (raw.source_url) out.push(`[Read the full issue](${raw.source_url})`, "");
  if (Array.isArray(raw.findings) && raw.findings.length) {
    out.push("## Key findings", "");
    for (const f of raw.findings) {
      if (f && (f.value || f.label)) out.push(`- **${htmlToText(f.value)}** ${htmlToText(f.label)}`);
    }
    out.push("");
  }
  if (raw.content) out.push(researchHtmlToMarkdown(raw.content), "");
  if (Array.isArray(raw.faq) && raw.faq.length) {
    out.push("## Questions", "");
    for (const q of raw.faq) {
      if (q && q.question) out.push(`### ${htmlToText(q.question)}`, "", htmlToText(q.answer), "");
    }
  }

  const markdown =
    out
      .join("\n")
      .replace(/\]\(\/(?!\/)/g, `](${MAIN_SITE}/`)
      .replace(/\n{3,}/g, "\n\n")
      .trim() + "\n";
  return { slug, title, description, canonical, markdown };
}

/**
 * One AEO glossary term (cc_glossary seed) as Markdown. The fields and their
 * headings match single-cc_glossary.php on the main site; an empty field is
 * skipped there and here. `titles` maps slug to title for the related links.
 */
export function glossaryToMarkdown(raw: any, titles: Map<string, string>): PageDoc {
  const slug = String(raw.slug || "");
  const title = htmlToText(raw.title) || slug;
  const definition = htmlToText(raw.content || "");
  const description = htmlToText(raw.excerpt || "") || definition;
  const canonical = `${MAIN_SITE}/aeo-glossary/${slug}/`;
  const meta = raw.meta || {};
  const lines = (v: unknown) =>
    String(v || "").split("\n").map((x) => x.trim()).filter(Boolean);

  const out: string[] = [];
  out.push(`# ${title}`, "");
  if (definition) out.push(`> ${definition}`, "");
  out.push(`*Source: [${canonical}](${canonical})*`, "");
  const bits = [
    raw.topic ? `Topic: ${htmlToText(raw.topic)}` : "",
    lines(meta.aliases).length ? `Also called: ${lines(meta.aliases).map(htmlToText).join(", ")}` : "",
  ].filter(Boolean);
  if (bits.length) out.push(`*${bits.join(". ")}*`, "");
  out.push("---", "");
  const sections: [string, unknown][] = [
    ["Why it matters", meta.why],
    ["Example (illustrative, not a client result)", meta.example],
    ["What to check", meta.check],
    ["What this does not tell you", meta.limitation],
  ];
  for (const [heading, value] of sections) {
    const text = htmlToText(value);
    if (text) out.push(`## ${heading}`, "", text, "");
  }
  const sources = lines(meta.sources);
  if (sources.length) {
    out.push("## Sources", "");
    for (const row of sources) {
      const [name, url, kind] = row.split("|").map((x) => x.trim());
      const label = url ? `[${name}](${url})` : name;
      out.push(`- ${label}${kind ? ` (${kind})` : ""}`);
    }
    const tail = [
      meta.evidence ? `Evidence type: ${htmlToText(meta.evidence)}` : "",
      meta.source_checked ? `Sources checked on ${htmlToText(meta.source_checked)}` : "",
    ].filter(Boolean);
    out.push("");
    if (tail.length) out.push(`*${tail.join(". ")}*`, "");
  }
  const related = lines(meta.related).filter((s) => titles.has(s));
  if (related.length) {
    out.push("## Related terms", "");
    for (const s of related) out.push(`- [${titles.get(s)}](https://llms.contentcucumber.com/aeo-glossary/${s}.md)`);
    out.push("");
  }

  const markdown = out.join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
  return { slug, title, description, canonical, markdown };
}

/**
 * A blog post (wp/v2 posts on contentcucumber.com) as Markdown. The source is
 * the per-post JSON that `sync-landing-data.py --set blog` exports from the
 * live site into src/data/blog/. The body is editor HTML, so scripts, styles,
 * embeds and images are dropped before the research converter runs, and h4
 * becomes ###. The FAQ pairs are the RequestDesk Connector's (aeo-data), the
 * same pairs the live page shows and puts in its FAQPage schema. Canonical is
 * the post's own link.
 */
const SITE_DEFAULT_DESCRIPTION = "Real humans writing real content.";

export function blogToMarkdown(raw: any): PageDoc {
  const slug = String(raw.slug || "");
  const title = htmlToText(raw.title) || slug;
  const seo = htmlToText(raw.seo_description || "");
  // A post with no description of its own inherits the site default from
  // Yoast; the excerpt describes the post better than that.
  const description =
    seo && !seo.startsWith(SITE_DEFAULT_DESCRIPTION)
      ? seo
      : htmlToText(raw.excerpt || "").replace(/\s*\[(…|&hellip;|\.\.\.)\]\s*$/, "…");
  const canonical = String(raw.link || `${MAIN_SITE}/blog/${slug}/`);

  const out: string[] = [];
  out.push(`# ${title}`, "");
  if (description) out.push(`> ${description}`, "");
  out.push(`*Source: [${canonical}](${canonical})*`, "");
  const bits = [
    raw.author ? `By ${htmlToText(raw.author)}` : "",
    raw.date_published ? `Published ${raw.date_published}` : "",
    raw.date_modified && raw.date_modified !== raw.date_published ? `Updated ${raw.date_modified}` : "",
  ].filter(Boolean);
  if (bits.length) out.push(`*${bits.join(". ")}*`, "");
  out.push("---", "");
  const body = String(raw.content || "")
    .replace(/<(script|style|noscript|iframe|svg)[^>]*>[\s\S]*?<\/\1>/gi, "")
    // An escaped < or > in the text would be decoded mid-conversion and then
    // eaten by the final tag strip, taking everything up to the next > with it
    // (the Hyva post lost its second half to "&lt;&#8211;"). Park them in
    // private-use characters and put them back at the end.
    .replace(/&lt;|&#0*60;|&#x0*3c;/gi, "\uE000")
    .replace(/&gt;|&#0*62;|&#x0*3e;/gi, "\uE001")
    .replace(/<figcaption[^>]*>([\s\S]*?)<\/figcaption>/gi, "<p><em>$1</em></p>")
    .replace(/<img[^>]*>/gi, "")
    .replace(/<h4[^>]*>([\s\S]*?)<\/h4>/gi, "<h3>$1</h3>")
    // Older posts put their whole body inside a one-cell table. Each cell
    // becomes paragraphs (a double <br> is a paragraph break), so the text
    // survives the converter instead of being stripped with the table tags.
    .replace(/<(td|th)[^>]*>([\s\S]*?)<\/\1>/gi, (_m, _t, t) =>
      String(t).split(/(?:<br\s*\/?>\s*){2,}/i).map((x) => `<p>${x}</p>`).join(""));
  // Text the converter leaves outside a <p> keeps its raw entities; decode them.
  const bodyMd = researchHtmlToMarkdown(body)
    .split("\n")
    .map((line) => (/&[a-zA-Z0-9#]+;/.test(line) ? htmlToText(line) : line))
    .join("\n")
    .replace(/\uE000/g, "<")
    .replace(/\uE001/g, ">");
  out.push(bodyMd, "");
  if (Array.isArray(raw.faq) && raw.faq.length) {
    out.push("## Frequently asked questions", "");
    for (const q of raw.faq) {
      if (q && q.question) out.push(`### ${htmlToText(q.question)}`, "", htmlToText(q.answer), "");
    }
  }
  const markdown =
    out
      .join("\n")
      .replace(/\]\(\/(?!\/)/g, `](${MAIN_SITE}/`)
      .replace(/\n{3,}/g, "\n\n")
      .trim() + "\n";
  return { slug, title, description, canonical, markdown };
}
