// 从我们自己犯过的错来的 ESLint 规则。每条都对应一类修过不止一次的 bug，报错信息直接写怎么改对。
// 加新规则前先看 agent_docs/lint-rules.md：能从类型或设计上消掉的不写规则；误报多的不要。文件名带 .config 是为了让放行检查把它当规则文件看，不能悄悄改松。

/** 字符串字面量的值；不是字面量返回 null */
const literal = (node) => (node?.type === "Literal" && typeof node.value === "string" ? node.value : null);
const propertyName = (node) => (node?.type === "MemberExpression" ? (node.computed ? literal(node.property) : node.property.name) : null);
const unwrap = (node) => {
  while (node && ["ChainExpression", "TSAsExpression", "TSNonNullExpression", "TSSatisfiesExpression"].includes(node.type)) node = node.expression;
  return node;
};

const beijingDate = {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      utc: "toISOString() 是 UTC 日期，北京时间 0 点到 8 点会早一天。改用 lib/utils/beijing-date.ts 的 beijingDate(date)。",
    },
  },
  create: (context) => ({
    CallExpression(node) {
      if (!["slice", "split", "substring", "substr"].includes(propertyName(node.callee))) return;
      const inner = unwrap(node.callee.object);
      if (inner?.type === "CallExpression" && propertyName(inner.callee) === "toISOString") context.report({ node, messageId: "utc" });
    },
  }),
};

const LOCAL_CLOCK = new Set(["getDay", "getDate", "getHours", "getMonth", "getFullYear", "setDate", "setHours", "setMonth", "setFullYear"]);
const noServerLocalTime = {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      local: "服务器上的 {{name}}() 跟着机器的时区走，不一定是北京时间，星期和日期会差一天。先用 lib/utils/beijing-date.ts 的 beijingClock(date) 换成北京时间，再用 {{utc}}()；要拿它去查数据库，改完记得减回 8 小时。",
    },
  },
  create: (context) => ({
    CallExpression(node) {
      const name = propertyName(node.callee);
      if (LOCAL_CLOCK.has(name)) context.report({ node, messageId: "local", data: { name, utc: name.replace(/^(get|set)/, "$1UTC") } });
    },
  }),
};

const isKeyCompare = (node, value) =>
  node?.type === "BinaryExpression" && /^[!=]==?$/.test(node.operator) &&
  ((propertyName(unwrap(node.left)) === "key" && literal(node.right) === value) || (propertyName(unwrap(node.right)) === "key" && literal(node.left) === value));
const enterKeyIme = {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      enter: "用拼音选字时也会按回车，这样写会把没打完的字提交出去。改用 lib/utils/send-key.ts 的 isSendKey(event)。",
    },
  },
  create: (context) => ({
    BinaryExpression(node) {
      if (!isKeyCompare(node, "Enter")) return;
      // 「回车或空格」是把卡片当按钮用，不是在输入框里打字
      let top = node;
      while (top.parent.type === "LogicalExpression") top = top.parent;
      const hasSpace = (n) => (n.type === "LogicalExpression" ? hasSpace(n.left) || hasSpace(n.right) : isKeyCompare(n, " "));
      if (!hasSpace(top)) context.report({ node, messageId: "enter" });
    },
  }),
};

const OPTION_PAIRS = { label: "id", id: "label", content: "text", text: "content" };
const quizOptionsReader = {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      shape: "测验选项在库里有 {label, content} 和 {id, text} 两种写法，各处自己兼容，已经读错过五次。改用 lib/utils/task-quiz-options.ts 的 quizOptions(raw)，读出来统一是 {label, content}。",
    },
  },
  create: (context) => ({
    LogicalExpression(node) {
      if (node.operator === "&&") return;
      const [left, right] = [unwrap(node.left), unwrap(node.right)];
      const name = propertyName(left);
      if (!OPTION_PAIRS[name] || propertyName(right) !== OPTION_PAIRS[name]) return;
      const same = context.sourceCode.getText(left.object) === context.sourceCode.getText(right.object);
      if (same) context.report({ node, messageId: "shape" });
    },
  }),
};

const storageKeyNeedsUser = {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      key: "浏览器里存的内容不会随退出登录清掉，学生共用电脑时，下一个人会看到上一个人的。存储键里要带用户编号（例如 `draft:${userId}:${id}`）。真的和人无关（图表样式、窗口位置），加一行 eslint-disable-next-line 写清理由。",
    },
  },
  create(context) {
    const mentionsUser = (node, scope, depth = 0) => {
      const text = context.sourceCode.getText(node);
      if (/(user|student|teacher)([?!]?\.|_)?id\b/i.test(text)) return true;
      if (depth > 2) return false;
      const names = text.match(/[A-Za-z_$][\w$]*/g) ?? [];
      // 键是先拼好放进变量的：顺着变量找回去
      return names.some((n) => {
        for (let s = scope; s; s = s.upper) {
          const def = s.set.get(n)?.defs[0]?.node;
          if (def) return def.type === "VariableDeclarator" && def.init ? mentionsUser(def.init, s, depth + 1) : false;
        }
        return false;
      });
    };
    return {
      CallExpression(node) {
        if (propertyName(node.callee) !== "setItem" || !/(^|\.)(local|session)Storage$/.test(context.sourceCode.getText(node.callee.object))) return;
        if (node.arguments[0] && !mentionsUser(node.arguments[0], context.sourceCode.getScope(node))) context.report({ node: node.arguments[0], messageId: "key" });
      },
    };
  },
};

/** 课程.class.name；「班级关联」cc.class.name、「任务」instance.class.name 不是课程，不管 */
const courseClassName = {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      single: "一门课可以有几个班，2026-05 起新建的课只写 classes，class 是空的：直接读会没有班级名，或整页崩掉。改用 lib/utils/teacher-courses-transforms.ts 的 courseClassLabel(course)，要一个个班名用 buildClassNames(course)。",
    },
  },
  create: (context) => ({
    MemberExpression(node) {
      if (propertyName(node) !== "name" || propertyName(node.object) !== "class") return;
      const owner = node.object.object;
      const name = owner.type === "Identifier" ? owner.name : propertyName(owner);
      if (/^(c|course|\w+Course)$/.test(name ?? "")) context.report({ node, messageId: "single" });
    },
  }),
};

/** 从哪些地方导入算「网站代码」 */
const PRODUCT = /^(@\/|(\.\.?\/)+((app|lib|components|features|prisma|scripts)\/|eslint-rules))(?!tests\/)/;
const TESTS = new Set(["it", "test"]);
const testRunsProductCode = {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      hollow: "这条测试没有运行任何网站代码：逻辑是在测试里另抄的一份，或者只是在源码里找字符串。网站坏了它照样通过。改成导入真正的函数或接口来测；测不到就别写。",
    },
  },
  create(context) {
    const { sourceCode } = context;
    const real = new Set(); // 这个文件里最终会用到网站代码的名字
    const waiting = []; // [名字, 它依赖的语法节点]
    const tests = [];
    const reaches = (node) => {
      let hit = false;
      const visit = (n) => {
        if (hit || !n || typeof n.type !== "string") return;
        if (n.type === "Identifier" && real.has(n.name)) hit = true;
        else if (n.type === "JSXIdentifier" && real.has(n.name)) hit = true;
        else if (n.type === "ImportExpression" && PRODUCT.test(literal(n.source) ?? sourceCode.getText(n.source).slice(1))) hit = true;
        else for (const key of sourceCode.visitorKeys[n.type] ?? []) for (const child of [n[key]].flat()) visit(child);
      };
      visit(node);
      return hit;
    };
    const names = (pattern, out = []) => {
      if (!pattern) return out;
      if (pattern.type === "Identifier") out.push(pattern.name);
      else if (pattern.type === "ObjectPattern") pattern.properties.forEach((p) => names(p.value ?? p.argument, out));
      else if (pattern.type === "ArrayPattern") pattern.elements.forEach((p) => names(p, out));
      else if (pattern.type === "AssignmentPattern") names(pattern.left, out);
      return out;
    };
    return {
      ImportDeclaration(node) {
        if (node.importKind !== "type" && PRODUCT.test(node.source.value)) node.specifiers.filter((s) => s.importKind !== "type").forEach((s) => real.add(s.local.name));
      },
      VariableDeclarator: (node) => { if (node.init) names(node.id).forEach((n) => waiting.push([n, node.init])); },
      AssignmentExpression: (node) => names(node.left).forEach((n) => waiting.push([n, node.right])),
      FunctionDeclaration: (node) => { if (node.id) waiting.push([node.id.name, node.body]); },
      ForOfStatement: (node) => { if (node.left.type === "VariableDeclaration") names(node.left.declarations[0].id).forEach((n) => waiting.push([n, node.right])); },
      CallExpression(node) {
        // 列表.forEach((x) => …)、describe.each(列表)(名字, (x) => …)：x 是从列表来的
        for (const fn of node.arguments) if (/Function/.test(fn.type)) fn.params.forEach((p) => names(p).forEach((n) => waiting.push([n, node.callee])));
        // it(...)、it.each(...)(...)、it.skipIf(...)(...)
        let callee = node.callee;
        while (callee.type === "CallExpression" || callee.type === "MemberExpression") callee = callee.type === "CallExpression" ? callee.callee : callee.object;
        const isTable = node.callee.type === "MemberExpression"; // it.each(表格) 本身还不是一条测试
        if (callee.type === "Identifier" && TESTS.has(callee.name) && !isTable && node.arguments.length > 1) tests.push(node);
      },
      "Program:exit"() {
        for (let grew = true; grew;) {
          grew = false;
          for (const [name, node] of waiting) if (!real.has(name) && reaches(node)) { real.add(name); grew = true; }
        }
        for (const node of tests) if (!reaches(node)) context.report({ node: node.callee, messageId: "hollow" });
      },
    };
  },
};

const rules = {
  "beijing-date": beijingDate,
  "no-server-local-time": noServerLocalTime,
  "enter-key-ime": enterKeyIme,
  "quiz-options-reader": quizOptionsReader,
  "storage-key-needs-user": storageKeyNeedsUser,
  "course-class-name": courseClassName,
  "test-runs-product-code": testRunsProductCode,
};
const plugin = { meta: { name: "finsim" }, rules };
export default plugin;
