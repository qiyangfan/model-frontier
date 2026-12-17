// 同一家厂商在不同榜单和旧分享链接中的写法。
const CREATOR_ALIASES = new Map([
  ["minimax", "MiniMax"],
  ["z.ai", "Z AI"],
  ["z ai", "Z AI"],
]);

export function canonicalCreator(creator) {
  return typeof creator === "string"
    ? (CREATOR_ALIASES.get(creator.toLowerCase()) ?? creator)
    : creator;
}
