"use client";

import Image from "next/image";
import { useState } from "react";

export function StoryImage({ src }: { src: string }) {
  const [failed, setFailed] = useState("");
  if (failed === src) return null;
  return <Image unoptimized src={src} alt="" width={960} height={540}
    referrerPolicy="no-referrer" onError={() => setFailed(src)} className="story-image" />;
}
