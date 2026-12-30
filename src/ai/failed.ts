// 单独放一个文件：叫 AI 的、读它回话的都要用它，读回话的那一头不该因此牵连上叫 AI 的代码。

/** AI 这次没用上。message 是原因，给人看的；里面可能有它的原话，往外说之前要先收拾（盖钥匙、限长） */
export class AiFailed extends Error {}
