// Makes real files from a typed request: a resume (.docx) and a slide deck (.pptx).
// The AI writes the content; without a key, a clean template is filled from what the user typed.
import { AlignmentType, BorderStyle, Document, HeadingLevel, Packer, Paragraph, TextRun } from "docx";
import PptxGenJS from "pptxgenjs";
import { z } from "zod";
import { aiFailed, askAI, hasAI } from "./ai";

const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const PPTX = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "file";

// ---------- resume ----------
const Resume = z.object({
  name: z.string(),
  headline: z.string(),
  contact: z.string().describe("email · phone · city · links, one line"),
  summary: z.string(),
  sections: z.array(z.object({
    title: z.string().describe("Experience, Projects, Education, Skills, Achievements…"),
    items: z.array(z.object({ heading: z.string(), sub: z.string().nullable().describe("org · dates"), bullets: z.array(z.string()) })),
  })),
});
type ResumeData = z.infer<typeof Resume>;

async function resumeContent(details: string, name?: string): Promise<ResumeData> {
  if (hasAI()) try {
    return await askAI(
      Resume,
      "Write a one-page resume for a student or early-career professional from their details. Strong action verbs, numbers where the details give them, no invented employers, degrees, dates or numbers: if something isn't given, leave it out. Order sections by strength.",
      `${name ? `Name: ${name}\n` : ""}Details:\n${details}`,
    );
  } catch (e) {
    aiFailed(e);
  }
  // drop the request itself ("make my resume:", "email it to … tomorrow"), keep the facts
  const lines = details
    .replace(/^\s*(please\s+)?(make|create|build|write|update)\s+(me\s+)?(my|a)\s+(resume|cv)\s*(:|with|from|using)?/i, "")
    .split(/\n|;|\. /)
    .map((l) => l.trim())
    .filter((l) => l.length > 2 && !/\b(email|send|mail|share)\s+(it|this|them)\b|@/i.test(l));
  return {
    name: name ?? "Your Name",
    headline: lines[0]?.slice(0, 80) ?? "",
    contact: details.match(/(?:my (?:email|mail)(?: is)?:?\s*)([\w.+-]+@[\w-]+\.[\w.]+)/i)?.[1] ?? "", // only "my email is …", never a recipient
    summary: lines.slice(0, 2).join(". "),
    sections: [{ title: "Highlights", items: [{ heading: "Details", sub: null, bullets: lines.slice(1, 12) }] }],
  };
}

export async function makeResume(details: string, name?: string) {
  const r = await resumeContent(details, name);
  const rule = { bottom: { style: BorderStyle.SINGLE, size: 6, color: "7A68D8", space: 2 } };
  const doc = new Document({
    styles: { default: { document: { run: { font: "Calibri", size: 21 } } } },
    sections: [{
      properties: { page: { margin: { top: 720, bottom: 720, left: 864, right: 864 } } },
      children: [
        new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: r.name, bold: true, size: 36 })] }),
        new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: r.headline, size: 22, color: "555555" })] }),
        new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 160 }, children: [new TextRun({ text: r.contact, size: 19 })] }),
        ...(r.summary ? [new Paragraph({ spacing: { after: 120 }, children: [new TextRun(r.summary)] })] : []),
        ...r.sections.flatMap((s) => [
          new Paragraph({ heading: HeadingLevel.HEADING_2, border: rule, spacing: { before: 200, after: 80 }, children: [new TextRun({ text: s.title.toUpperCase(), bold: true, size: 22, color: "2B2118" })] }),
          ...s.items.flatMap((it) => [
            new Paragraph({ spacing: { before: 80 }, children: [new TextRun({ text: it.heading, bold: true }), ...(it.sub ? [new TextRun({ text: `  ·  ${it.sub}`, color: "555555" })] : [])] }),
            ...it.bullets.map((b) => new Paragraph({ bullet: { level: 0 }, children: [new TextRun(b)] })),
          ]),
        ]),
      ],
    }],
  });
  return { name: `${slug(r.name)}-resume.docx`, mime: DOCX, data: Buffer.from(await Packer.toBuffer(doc)), title: `Resume: ${r.name}` };
}

// ---------- slides ----------
const Deck = z.object({
  title: z.string(),
  subtitle: z.string(),
  slides: z.array(z.object({ title: z.string(), bullets: z.array(z.string()).describe("3–5 short bullets"), notes: z.string().describe("what to say") })),
});
type DeckData = z.infer<typeof Deck>;

async function deckContent(topic: string, count: number): Promise<DeckData> {
  if (hasAI()) try {
    return await askAI(Deck, `Write a clear ${count}-slide presentation for a student or young professional. Short bullets (max ~10 words), one idea per slide, a closing slide with takeaways. Speaker notes say what to explain.`, `Topic and details:\n${topic}`);
  } catch (e) {
    aiFailed(e);
  }
  const parts = topic.split(/\n|;|,| and /).map((p) => p.trim()).filter((p) => p.length > 2);
  const title = parts[0]?.replace(/^(make|create|build)\s+(an?\s+)?(ppt|presentation|deck|slides?)\s+(on|about)\s+/i, "") ?? topic;
  return {
    title: title.charAt(0).toUpperCase() + title.slice(1),
    subtitle: "Made with yolo",
    slides: [
      { title: "Overview", bullets: parts.slice(0, 4).length ? parts.slice(0, 4) : [title], notes: "Introduce the topic." },
      ...parts.slice(1, count - 1).map((p) => ({ title: p.charAt(0).toUpperCase() + p.slice(1), bullets: ["Key point", "Example", "Why it matters"], notes: `Explain ${p}.` })),
      { title: "Key takeaways", bullets: ["Summary of the main ideas", "Questions?"], notes: "Wrap up." },
    ],
  };
}

export async function makeSlides(topic: string, count = 6) {
  const d = await deckContent(topic, Math.min(Math.max(count, 3), 15));
  const p = new PptxGenJS();
  p.layout = "LAYOUT_WIDE";
  const ink = "2B2118", accent = "7A68D8", soft = "E9E1FD";
  const cover = p.addSlide();
  cover.background = { color: soft };
  cover.addText(d.title, { x: 0.8, y: 2.3, w: 11.7, h: 1.4, fontSize: 44, bold: true, color: ink, fontFace: "Calibri" });
  cover.addText(d.subtitle, { x: 0.8, y: 3.8, w: 11.7, h: 0.6, fontSize: 20, color: accent, fontFace: "Calibri" });
  for (const s of d.slides) {
    const sl = p.addSlide();
    sl.addShape("rect", { x: 0, y: 0, w: 0.25, h: 7.5, fill: { color: accent } });
    sl.addText(s.title, { x: 0.8, y: 0.5, w: 11.7, h: 0.9, fontSize: 32, bold: true, color: ink, fontFace: "Calibri" });
    sl.addText(s.bullets.map((b) => ({ text: b, options: { bullet: true, breakLine: true } })), { x: 0.8, y: 1.6, w: 11.7, h: 5.2, fontSize: 22, color: ink, fontFace: "Calibri", valign: "top", paraSpaceAfter: 10 });
    if (s.notes) sl.addNotes(s.notes);
  }
  const data = Buffer.from((await p.write({ outputType: "nodebuffer" })) as ArrayBuffer);
  return { name: `${slug(d.title)}.pptx`, mime: PPTX, data, title: `Slides: ${d.title}` };
}
