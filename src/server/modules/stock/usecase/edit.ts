import type { StockDependencies } from "../domain/ports";
import { change } from "./change";
export const edit = (
  id: string,
  text: string,
  images: string[] | undefined,
  deps: StockDependencies,
) => change(id, "edit", { text, ...(images === undefined ? {} : { images }) }, deps);
