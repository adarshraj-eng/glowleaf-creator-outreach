import { errorResponse } from "@/lib/api";
import { buildWorkbook } from "@/lib/demo";

export const runtime = "nodejs";

const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/** GET /api/template -> blank roster template. GET /api/template?demo=1 -> a filled demo roster. */
export async function GET(req: Request) {
  try {
    const demo = new URL(req.url).searchParams.get("demo") === "1";
    const buf = await buildWorkbook(demo);
    return new Response(new Uint8Array(buf), {
      headers: {
        "Content-Type": XLSX,
        "Content-Disposition": `attachment; filename="${demo ? "glowleaf-demo-roster" : "glowleaf-roster-template"}.xlsx"`,
        "Access-Control-Allow-Origin": "*",
      },
    });
  } catch (e) {
    return errorResponse(e, "template download");
  }
}
