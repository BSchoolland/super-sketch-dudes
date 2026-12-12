import { MAP_PAD } from "../shared/map-strokes";

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

/** A POST /map-forge body: a blank drawing called `name`. */
export const blankMap = (name: string) => ({
  name, drawing: PNG, markup: PNG,
  strokes: { version: 1, size: [MAP_PAD.w, MAP_PAD.h], layers: { drawing: [], markup: [] }, texts: [] },
});
