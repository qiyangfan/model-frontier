// 同一家厂商在不同榜单和旧分享链接中的写法。
export function canonicalCreator(creator) {
  return typeof creator === "string" && creator.toLowerCase() === "minimax"
    ? "MiniMax"
    : creator;
}
