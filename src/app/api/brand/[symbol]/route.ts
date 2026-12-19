import { eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { trades } from "@/db/tables";
import { getAlpaca } from "@/lib/alpaca/client";

export async function GET(_req:Request,{params}:{params:Promise<{symbol:string}>}) {
  const {symbol}=await params;
  const absent=()=>new Response(null,{status:404,headers:{"Cache-Control":"public, max-age=900, s-maxage=900"}});
  if (!/^[A-Z][A-Z0-9.-]{0,11}$/.test(symbol)) return absent();
  try {
    const [known]=await getDb().select({symbol:trades.symbol}).from(trades).where(eq(trades.symbol,symbol)).limit(1);
    if (!known) return absent();
    const image=await getAlpaca().marketData.logos.logos({symbol,placeholder:false},{signal:AbortSignal.timeout(3000)});
    if (!["image/png","image/jpeg","image/webp"].includes(image.type) || image.size>512000) return absent();
    return new Response(image,{headers:{"Content-Type":image.type,"X-Content-Type-Options":"nosniff","Cache-Control":"public, max-age=86400, s-maxage=604800"}});
  } catch {return absent();}
}
