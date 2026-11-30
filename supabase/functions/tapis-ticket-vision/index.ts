import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  try {
    const apiKey = Deno.env.get("GEMINI_API_KEY");
    if (!apiKey) return json({ error: "مفتاح Gemini غير مضبوط بعد. أضف GEMINI_API_KEY في Supabase > Edge Functions > Secrets." }, 503);
    const body = await req.json();
    const imageBase64 = String(body?.imageBase64 || "");
    const mimeType = String(body?.mimeType || "image/jpeg");
    const modelHint = String(body?.modelHint || "").trim().slice(0, 80);
    if (!imageBase64 || imageBase64.length > 12000000) return json({ error: "الصورة فارغة أو كبيرة جداً. جرّب صورة أصغر." }, 400);
    if (!["image/jpeg", "image/png", "image/webp"].includes(mimeType)) return json({ error: "صيغة الصورة غير مدعومة." }, 400);
    const prompt = "أنت خبير قراءة ملصقات السجاد. حلّل الصورة بصرياً مباشرة باستخدام الرؤية متعددة الوسائط. استخرج ستة حقول كما تظهر مطبوعة: type (مثل TAPIS أو ENS TAPIS أو ENS DL)، denomination (اسم الموديل)، dimension (المقاس مع رمز النوع مثل R 160x160 أو T 165x230)، dessin (كود الرسم)، couleur (اللون)، code_barres. مهم جداً: code_barres هو الرقم المطبوع بجانب رمز QR تحديداً؛ لا تستعمل الباركود الخطي العمودي ولا أرقام المرجع. الرقم بجانب QR غالباً يبدأ بـ 91. وجّه الصورة ذهنياً إذا كانت مائلة أو عمودية واربط القيم بعناوينها. ميّز 0/O و1/I و5/S و8/B. لا تخمّن: إذا كانت قيمة غير واضحة أرجعها نصاً فارغاً وأضف اسمها إلى review. اسم الموديل المتوقع في هذه الدفعة (للسياق فقط وليس لتعويض نص غير مقروء): " + (modelHint || "غير محدد") + ". أعد JSON فقط بالمفاتيح type, denomination, dimension, dessin, couleur, code_barres, review. الحقول الستة نصوص وreview مصفوفة نصوص.";
    const response = await fetch("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash:generateContent", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: prompt }, { inlineData: { mimeType, data: imageBase64 } }] }],
        generationConfig: { temperature: 0.1, responseMimeType: "application/json", responseSchema: {
          type: "OBJECT", properties: { type: {type:"STRING"}, denomination: {type:"STRING"}, dimension: {type:"STRING"}, dessin: {type:"STRING"}, couleur: {type:"STRING"}, code_barres: {type:"STRING"}, review: {type:"ARRAY", items:{type:"STRING"}} },
          required: ["type","denomination","dimension","dessin","couleur","code_barres","review"]
        } }
      })
    });
    const result = await response.json();
    if (!response.ok) return json({ error: result?.error?.message || "Gemini Vision لم يتمكن من تحليل الصورة." }, response.status >= 500 ? 502 : response.status);
    const raw = result?.candidates?.[0]?.content?.parts?.map((part: any) => part.text || "").join("").trim();
    if (!raw) return json({ error: "Gemini لم يرجع نصاً. جرّب صورة أوضح." }, 502);
    let fields: any;
    try { fields = JSON.parse(raw); } catch { return json({ error: "استجابة Gemini ليست JSON صالحاً. أعد المحاولة." }, 502); }
    const clean = (value: unknown) => typeof value === "string" ? value.trim().slice(0, 100) : "";
    const normalized = { type: clean(fields.type), denomination: clean(fields.denomination), dimension: clean(fields.dimension), dessin: clean(fields.dessin), couleur: clean(fields.couleur), code_barres: clean(fields.code_barres).replace(/\\s+/g, "") };
    const review = Array.isArray(fields.review) ? fields.review.map(clean).filter(Boolean).slice(0, 6) : [];
    return json({ fields: normalized, review, model: result.modelVersion || "gemini-3.5-flash" });
  } catch (error) { return json({ error: error instanceof Error ? error.message : "Erreur interne pendant la lecture." }, 500); }
});
