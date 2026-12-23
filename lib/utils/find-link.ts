/** 网址的开头：http(s)://、www.，或像 pan.baidu.com/s/1abc 这样漏写了 https:// 的。邮箱、别的协议和 1.5/2.0 这样的数字不算 */
const START =
  /https?:\/\/|(^|[^\w@./:-]|[^a-z]:)(?:www\.(?=[a-z0-9])|[a-z0-9-]{1,63}(?:\.[a-z0-9-]{1,63}){0,5}?(?:\.[a-z]{2,}(?=\/)|\.(?:com|cn|net|org|edu)(?![\w@-]|\.\w)))/i;

/** 「提取码1234」这样的说明。后面紧跟着 / 或 .pdf 的是文件名，不算 */
const CODE_NOTE = /(提取码|访问码|密码|口令|验证码)[是为]?[:：]?[【（(]?[a-z0-9]{4}(?![a-z0-9]*(\/|\.[a-z0-9]))/i;

/** 文件名在这里结束：「.pdf」后面没有了，或者接着的是中文 */
const FILE_END = /\.[a-z][a-z0-9]{1,4}(?=[.,;:!?]*([\u2000-\uffef]|$))/i;

/**
 * 从网址开头读到网址结束。中文里网址后面常常不空格就接着写说明（…/1abc，提取码1234），
 * 网址里又可以有中文和中文标点（课件，第三章.pdf），所以要分清哪些字是网址、哪些是说明。
 */
function readAddress(text: string): string {
  // 空白和引号不会出现在网址里；最多读 2000 个字，免得超长文字拖慢页面
  let address = /^[^\s\u200b"“”<>`]{1,2000}/.exec(text)?.[0] ?? "";
  const endAt = (index: number) => {
    if (index >= 0) address = address.slice(0, index);
  };

  // 紧接着又是一个网址，前一个就到这里；?url=https://… 这种是同一个
  const next = address.slice(8).search(/[^/=?]https?:\/\//i);
  if (next >= 0) endAt(next + 9);
  // 没有配对的右括号在网址外面：（https://…）、[课件](https://…)
  let open = 0;
  for (const { 0: bracket, index } of address.matchAll(/[([（【《「)\]）】》」]/g)) {
    open += "([（【《「".includes(bracket) ? 1 : -1;
    if (open < 0) {
      endAt(index);
      break;
    }
  }
  endAt(address.search(CODE_NOTE));

  const chinese = address.search(/[\u2000-\uffef]/);
  if (chinese >= 0) {
    const file = FILE_END.exec(address);
    if ("，。；：！？、".includes(address[chinese])) endAt(chinese); // …/1abc，第三章
    else if (file) endAt(file.index + file[0].length); // …/第三章（利率）.pdf 整个是文件名
    else if (!"/=&?#_+-".includes(address[chinese - 1])) endAt(chinese); // …/1abc里
    else endAt(address.search(/[，。；：！？、（【《「…—]/)); // …/第三章，先看这个
  }

  let end = address.length;
  while (end > 0 && ".,;:!?'*([{，。；：！？、（【《「…—‘’".includes(address[end - 1])) end--;
  return address.slice(0, end);
}

/** 一段话里的第一个网址：在原文的哪一段、打开哪个地址。只认 http / https */
export function findLink(text: string): { start: number; end: number; href: string } | null {
  let from = 0;
  for (let at = START.exec(text); at; at = START.exec(text.slice(from))) {
    const start = from + at.index + (at[1]?.length ?? 0);
    const address = readAddress(text.slice(start));
    from = start + address.length;
    try {
      return { start, end: from, href: new URL(/^https?:/i.test(address) ? address : `https://${address}`).href };
    } catch {
      // 只写了 https:// 这样的，不是网址，接着往后找
    }
  }
  return null;
}
