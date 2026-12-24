import { readFile, writeFile } from "node:fs/promises";
import { deflateSync, inflateSync } from "node:zlib";

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const name = Buffer.from(type);
  const output = Buffer.alloc(12 + data.length);
  output.writeUInt32BE(data.length, 0);
  name.copy(output, 4);
  data.copy(output, 8);
  output.writeUInt32BE(crc32(output.subarray(4, 8 + data.length)), 8 + data.length);
  return output;
}

function decodePng(source) {
  const signature = source.subarray(0, 8);
  if (!signature.equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    throw new Error("The source app icon must be a PNG.");
  }
  let width;
  let height;
  let bitDepth;
  let colorType;
  const compressed = [];
  for (let offset = 8; offset < source.length;) {
    const length = source.readUInt32BE(offset);
    const type = source.toString("ascii", offset + 4, offset + 8);
    const data = source.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      if (data[12] !== 0) throw new Error("Interlaced PNG icons are not supported.");
    }
    if (type === "IDAT") compressed.push(data);
    offset += length + 12;
  }
  if (bitDepth !== 8 || ![2, 6].includes(colorType)) {
    throw new Error("The source icon must be 8-bit RGB or RGBA.");
  }
  const channels = colorType === 6 ? 4 : 3;
  const stride = width * channels;
  const inflated = inflateSync(Buffer.concat(compressed));
  const pixels = Buffer.alloc(stride * height);
  let input = 0;
  for (let y = 0; y < height; y += 1) {
    const filter = inflated[input++];
    const row = y * stride;
    for (let x = 0; x < stride; x += 1) {
      const raw = inflated[input++];
      const left = x >= channels ? pixels[row + x - channels] : 0;
      const above = y > 0 ? pixels[row + x - stride] : 0;
      const upperLeft = y > 0 && x >= channels ? pixels[row + x - stride - channels] : 0;
      let predictor = 0;
      if (filter === 1) predictor = left;
      if (filter === 2) predictor = above;
      if (filter === 3) predictor = Math.floor((left + above) / 2);
      if (filter === 4) {
        const p = left + above - upperLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - above);
        const pc = Math.abs(p - upperLeft);
        predictor = pa <= pb && pa <= pc ? left : pb <= pc ? above : upperLeft;
      }
      pixels[row + x] = (raw + predictor) & 0xff;
    }
  }
  return { width, height, channels, pixels };
}

function resize(source, width, height, canvas = false, fit = 1) {
  const { width: inputWidth, height: inputHeight, channels, pixels } = source;
  const output = Buffer.alloc(width * height * 3);
  const scale = Math.min(width / inputWidth, height / inputHeight);
  const drawWidth = Math.round(inputWidth * scale * fit);
  const drawHeight = Math.round(inputHeight * scale * fit);
  const left = Math.floor((width - drawWidth) / 2);
  const top = Math.floor((height - drawHeight) / 2);
  if (canvas) {
    for (let i = 0; i < output.length; i += 3) {
      output[i] = 9;
      output[i + 1] = 13;
      output[i + 2] = 42;
    }
  }
  for (let y = 0; y < drawHeight; y += 1) {
    const sourceY = (y + 0.5) * inputHeight / drawHeight - 0.5;
    const y0 = Math.max(0, Math.floor(sourceY));
    const y1 = Math.min(inputHeight - 1, y0 + 1);
    const fy = Math.max(0, sourceY - y0);
    for (let x = 0; x < drawWidth; x += 1) {
      const sourceX = (x + 0.5) * inputWidth / drawWidth - 0.5;
      const x0 = Math.max(0, Math.floor(sourceX));
      const x1 = Math.min(inputWidth - 1, x0 + 1);
      const fx = Math.max(0, sourceX - x0);
      const out = ((top + y) * width + left + x) * 3;
      for (let channel = 0; channel < 3; channel += 1) {
        const a = pixels[(y0 * inputWidth + x0) * channels + channel];
        const b = pixels[(y0 * inputWidth + x1) * channels + channel];
        const c = pixels[(y1 * inputWidth + x0) * channels + channel];
        const d = pixels[(y1 * inputWidth + x1) * channels + channel];
        const topValue = a + (b - a) * fx;
        const bottomValue = c + (d - c) * fx;
        output[out + channel] = Math.round(topValue + (bottomValue - topValue) * fy);
      }
    }
  }
  return output;
}

function encodePng(width, height, pixels) {
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const destination = y * (width * 3 + 1);
    rows[destination] = 0;
    pixels.copy(rows, destination + 1, y * width * 3, (y + 1) * width * 3);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const source = decodePng(await readFile(new URL("../public/app-icon.png", import.meta.url)));
for (const size of [192, 512]) {
  await writeFile(
    new URL(`../public/app-icon-${size}.png`, import.meta.url),
    encodePng(size, size, resize(source, size, size)),
  );
}
await writeFile(
  new URL("../public/app-icon-maskable-512.png", import.meta.url),
  encodePng(512, 512, resize(source, 512, 512, true, 0.8)),
);
await writeFile(
  new URL("../public/apple-touch-icon.png", import.meta.url),
  encodePng(180, 180, resize(source, 180, 180)),
);
await writeFile(
  new URL("../public/favicon.png", import.meta.url),
  encodePng(48, 48, resize(source, 48, 48)),
);
