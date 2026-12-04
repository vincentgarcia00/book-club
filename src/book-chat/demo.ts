import type IBook from "types/IBook";
import { chatConfig } from "./config";

export async function demoBooks(): Promise<IBook[]> {
  const cfg = chatConfig;
  if (cfg?.mode !== "demo") return [];
  const response = await fetch(cfg.apiUrl + "/demo-books", { credentials: "omit", cache: "no-store" });
  if (!response.ok) throw new Error("Synthetic demo catalog unavailable");
  const data: { books: IBook[] } = await response.json();
  if (!Array.isArray(data.books)) throw new Error("Invalid synthetic demo catalog");
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 320"><rect width="240" height="320" fill="#385272"/><path d="M72 95h96v128H72z" fill="#e8f0fc"/><path d="M91 128h58m-58 26h58m-58 26h45" stroke="#385272" stroke-width="5"/></svg>';
  return data.books.map(b => ({ ...b, genres: b.genres ?? [], image: "data:image/svg+xml," + encodeURIComponent(svg) }));
}
