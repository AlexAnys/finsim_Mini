/**
 * 全站文字 AI 用哪个模型，只在这里定：环境变量、老师的「AI 设置」、数据库里以前存过的选择都不起作用。
 * 这个名字由 DeepSeek 自动指到最新一版 Flash（https://api-docs.deepseek.com/updates）。
 * 换模型会改变评分：先按 tests/grading-samples/README.md 把固定样本重批一遍。
 */
export const TEXT_MODEL = "deepseek-flash";
// 只作测量：让试用站用真的 AI 走一遍，不合并
