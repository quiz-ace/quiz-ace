// Supabase Edge Function: generate-questions
// Secrets needed: ANTHROPIC_API_KEY  (optional: ANTHROPIC_MODEL)
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.57.4";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const apiKey = Deno.env.get("ANTHROPIC_API_KEY");
    if (!apiKey) return json({ configured: false });

    const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
      global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
    });
    const { data: { user } } = await sb.auth.getUser();
    if (!user) return json({ error: "Please log in again." }, 401);

    const b = await req.json();
    const count = Math.min(Math.max(parseInt(b.count) || 5, 1), 20);
    const topic = String(b.topic ?? "").slice(0, 300);
    const notes = String(b.notes ?? "").slice(0, 12000);
    if (!topic.trim() && !notes.trim()) return json({ error: "Enter a topic or paste some notes." }, 400);

    const { data: gate, error: ge } = await sb.rpc("ai_register_use");
    if (ge) return json({ error: ge.message }, 500);
    if (gate === "forbidden") return json({ error: "Your account cannot use the AI generator." }, 403);
    if (gate === "disabled") return json({ error: "The AI generator is switched off by an administrator." }, 403);
    if (gate === "limit") return json({ error: "You have reached today's AI generation limit. Try again tomorrow." }, 429);

    const system =
      "You write multiple-choice exam practice questions for Nigerian secondary-school and university-entrance students (JAMB, WAEC, NECO, Post-UTME). " +
      "Rules: be factually accurate; exactly one option is correct; options must be plausible and distinct; keep language clear. " +
      "Never claim a question comes from a real past paper or official syllabus. If study notes are provided, use ONLY facts found in the notes. " +
      'Reply with JSON only, no markdown: an array of objects {"body": string, "options": [4 strings], "answer": "A"|"B"|"C"|"D", "explanation": string}.';
    const user =
      `Write ${count} questions.\nExam: ${b.exam || "general"}\nSubject: ${b.subject || "unspecified"}\nDifficulty: ${b.difficulty || "mixed"}\n` +
      (topic ? `Topic: ${topic}\n` : "") + (notes ? `Study notes:\n"""\n${notes}\n"""\n` : "");

    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": apiKey, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({
        model: Deno.env.get("ANTHROPIC_MODEL") ?? "claude-sonnet-5-5",
        max_tokens: 4000, system, messages: [{ role: "user", content: user }],
      }),
    });
    if (!res.ok) return json({ error: `AI service error (${res.status}). Check the API key and model name.` }, 502);
    const out = await res.json();
    const text: string = out?.content?.[0]?.text ?? "";
    const m = text.match(/\[[\s\S]*\]/);
    if (!m) return json({ error: "The AI reply could not be read. Try again." }, 502);
    let arr: any[];
    try { arr = JSON.parse(m[0]); } catch { return json({ error: "The AI reply could not be read. Try again." }, 502); }
    const questions = arr.filter((q) =>
      q && typeof q.body === "string" && Array.isArray(q.options) && q.options.length >= 2 &&
      q.options.every((o: unknown) => typeof o === "string" && o.trim()) &&
      /^[A-F]$/.test(String(q.answer).toUpperCase()) &&
      String(q.answer).toUpperCase().charCodeAt(0) - 65 < q.options.length
    ).map((q) => ({ body: q.body, options: q.options, answer: String(q.answer).toUpperCase(), explanation: q.explanation ?? "" }));
    if (!questions.length) return json({ error: "No usable questions came back. Try again." }, 502);
    return json({ configured: true, questions, skipped: arr.length - questions.length });
  } catch (e) {
    return json({ error: "Something went wrong: " + (e as Error).message }, 500);
  }
});
