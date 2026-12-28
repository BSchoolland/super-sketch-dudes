import { describe, expect, it } from "vitest";
import { deflateSync } from "node:zlib";
import { decodePng, encodePng } from "../client/src/screens/png";

describe("png", () => {
  it("round-trips RGBA exactly", async () => {
    const w = 37, h = 11, data = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < data.length; i++) data[i] = (i * 97 + (i >> 3)) & 255;
    const back = await decodePng(await encodePng({ w, h, data }));
    expect(back.w).toBe(w);
    expect(back.h).toBe(h);
    expect(Array.from(back.data)).toEqual(Array.from(data));
  });

  it("reads a palette PNG with transparency", async () => {
    const crcless = (type: string, body: Uint8Array) => {
      // decodePng doesn't check CRCs, so zeros stand in
      const out = new Uint8Array(12 + body.length);
      new DataView(out.buffer).setUint32(0, body.length);
      for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
      out.set(body, 8);
      return out;
    };
    const ihdr = new Uint8Array(13);
    new DataView(ihdr.buffer).setUint32(0, 2); new DataView(ihdr.buffer).setUint32(4, 1);
    ihdr.set([8, 3, 0, 0, 0], 8);
    const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), crcless("IHDR", ihdr), crcless("PLTE", new Uint8Array([255, 0, 0, 0, 0, 255])),
      crcless("tRNS", new Uint8Array([128])), crcless("IDAT", new Uint8Array(deflateSync(Buffer.from([0, 0, 1])))), crcless("IEND", new Uint8Array())];
    const png = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) { png.set(p, at); at += p.length; }
    expect(Array.from((await decodePng(png)).data)).toEqual([255, 0, 0, 128, 0, 0, 255, 255]);
  });
});
