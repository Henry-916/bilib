/**
 * Retrieval evaluation dataset, version 1.
 *
 * Natural study material from four course Projects. Relevance labels were
 * assigned by reading each chunk and asking "does this passage answer or
 * directly address the query?" — never by checking token overlap. Changing
 * any content, query, scope or label requires bumping DATASET_VERSION so that
 * baselines stay comparable.
 */

export const DATASET_VERSION = 'retrieval-eval-v1';

export type QueryCategory =
  | 'exact'
  | 'keyword'
  | 'title'
  | 'paraphrase'
  | 'synonym'
  | 'chinese'
  | 'english'
  | 'mixed'
  | 'multi-source'
  | 'no-answer'
  | 'scoped';

export const REQUIRED_CATEGORIES: readonly QueryCategory[] = [
  'exact',
  'keyword',
  'title',
  'paraphrase',
  'synonym',
  'chinese',
  'english',
  'mixed',
  'multi-source',
  'no-answer',
  'scoped',
];

export interface EvalProject {
  key: string;
  name: string;
}

export interface EvalChunk {
  /** Stable dataset key: `<sourceKey>#<index>`. */
  key: string;
  cues: Array<{ fromMs: number; text: string }>;
}

export interface EvalSource {
  key: string;
  projectKeys: string[];
  title: string;
  tid: 'bilibili' | 'youtube';
  vid: string;
  url: string;
  chunks: EvalChunk[];
}

export interface EvalQuery {
  id: string;
  query: string;
  categories: QueryCategory[];
  /** Project keys searched; omitted means every Project in the dataset. */
  scope?: string[];
  /** Relevant chunk keys; empty means the query has no answer in scope. */
  relevant: string[];
}

export interface EvalDataset {
  version: string;
  projects: EvalProject[];
  sources: EvalSource[];
  queries: EvalQuery[];
}

function chunks(sourceKey: string, passages: Array<Array<[number, string]>>): EvalChunk[] {
  return passages.map((cues, index) => ({
    key: `${sourceKey}#${index}`,
    cues: cues.map(([fromMs, text]) => ({ fromMs, text })),
  }));
}

const PROJECTS: EvalProject[] = [
  { key: 'ml', name: '机器学习入门' },
  { key: 'vue', name: 'Vue 3 前端实战' },
  { key: 'ds', name: 'Data Structures' },
  { key: 'net', name: '计算机网络' },
];

const SOURCES: EvalSource[] = [
  {
    key: 'ml-linear',
    projectKeys: ['ml'],
    title: '线性回归与梯度下降',
    tid: 'bilibili',
    vid: 'BV1Mlcourse',
    url: 'https://www.bilibili.com/video/BV1Mlcourse?p=1',
    chunks: chunks('ml-linear', [
      [[12_000, '线性回归假设输出是输入特征的加权和再加上偏置，'], [18_500, '我们的目标是找到一组权重，让预测值和真实值之间的误差尽量小。常用的损失函数是均方误差 MSE。']],
      [[95_000, '梯度下降的思路是沿着损失函数梯度的反方向一步步更新参数。'], [102_000, '每一步走多远由学习率 learning rate 决定，学习率太大会震荡甚至发散，太小则收敛很慢。']],
      [[188_000, '批量梯度下降每次用全部样本计算梯度，随机梯度下降 SGD 每次只用一个样本，'], [197_000, '小批量 mini-batch 介于两者之间，是实际训练中最常用的做法。']],
      [[260_000, '在开始训练之前通常要对特征做标准化，把不同量纲的特征缩放到相近的范围，'], [268_000, '否则等高线会很扁，梯度下降会走出锯齿形的路径。']],
    ]),
  },
  {
    key: 'ml-logistic',
    projectKeys: ['ml'],
    title: '逻辑回归与分类',
    tid: 'bilibili',
    vid: 'BV1Mlcourse_2',
    url: 'https://www.bilibili.com/video/BV1Mlcourse?p=2',
    chunks: chunks('ml-logistic', [
      [[8_000, '逻辑回归虽然名字里有回归，但它解决的是二分类问题。'], [14_000, '它先计算线性组合，再通过 sigmoid 函数把结果压缩到 0 到 1 之间，解释为属于正类的概率。']],
      [[75_000, '逻辑回归不用均方误差，而是用交叉熵损失 cross-entropy，也叫对数损失。'], [83_000, '这样得到的损失函数是凸的，梯度下降可以找到全局最优。']],
      [[150_000, '分类模型不能只看准确率 accuracy。'], [155_000, '当正负样本极度不平衡时，要看精确率 precision、召回率 recall 以及它们的调和平均 F1。']],
      [[230_000, '通过调整判定阈值可以在精确率和召回率之间取舍，'], [238_000, '把不同阈值下的真正例率和假正例率画出来就是 ROC 曲线，曲线下面积叫 AUC。']],
    ]),
  },
  {
    key: 'ml-overfit',
    projectKeys: ['ml'],
    title: '过拟合与正则化',
    tid: 'bilibili',
    vid: 'BV1Mlcourse_3',
    url: 'https://www.bilibili.com/video/BV1Mlcourse?p=3',
    chunks: chunks('ml-overfit', [
      [[10_000, '模型在训练集上表现很好、在没见过的数据上却很差，这种现象叫过拟合 overfitting，'], [17_000, '说明模型记住了噪声而不是学到了规律。']],
      [[88_000, 'L2 正则化在损失函数里加上权重平方和的惩罚项，让权重整体变小；'], [96_000, 'L1 正则化加的是权重绝对值之和，会让一部分权重变成零，起到特征选择的作用。']],
      [[170_000, '交叉验证把训练数据分成 K 份，轮流用其中一份做验证、其余做训练，最后取平均表现，'], [180_000, '用来更可靠地选择超参数，比如正则化强度。']],
      [[250_000, '神经网络里还常用 dropout，在训练时随机让一部分神经元不工作，'], [257_000, '以及早停 early stopping，在验证集误差开始上升时停止训练。']],
    ]),
  },
  {
    key: 'py-dict',
    projectKeys: ['ml', 'ds'],
    title: 'Python 字典与哈希表',
    tid: 'bilibili',
    vid: 'BV1Pydicts',
    url: 'https://www.bilibili.com/video/BV1Pydicts?p=1',
    chunks: chunks('py-dict', [
      [[5_000, 'Python 的 dict 底层是一张哈希表。'], [9_000, '插入键值对时，先对键调用 hash 函数得到哈希值，再用它决定存放在数组的哪个槽位。']],
      [[64_000, '两个不同的键可能落到同一个槽位，这叫哈希冲突。'], [70_000, 'CPython 使用开放寻址法 open addressing 来解决冲突，沿着探测序列寻找下一个空位。']],
      [[130_000, '因为依赖哈希值，字典的键必须是不可变对象，比如字符串、数字和元组；'], [138_000, '列表不能作为键，否则会抛出 TypeError: unhashable type。']],
      [[200_000, '在平均情况下，字典的查找、插入和删除都是 O(1) 时间复杂度；'], [208_000, '当元素变多、负载因子过高时，字典会扩容并重新分布所有元素。']],
    ]),
  },
  {
    key: 'vue-reactivity',
    projectKeys: ['vue'],
    title: 'Vue 3 响应式原理：ref 与 reactive',
    tid: 'bilibili',
    vid: 'BV1Vue3course',
    url: 'https://www.bilibili.com/video/BV1Vue3course?p=1',
    chunks: chunks('vue-reactivity', [
      [[20_000, 'Vue 3 的响应式系统基于 JavaScript 的 Proxy。'], [26_000, 'reactive 会返回对象的代理，读取属性时收集依赖，修改属性时触发更新。']],
      [[90_000, 'ref 用来包装基本类型的值，比如数字和字符串，'], [96_000, '在脚本里要通过 .value 访问，在模板中会自动解包，不需要写 .value。']],
      [[160_000, '直接对 reactive 对象进行解构会丢失响应性，因为解构出来的是普通值。'], [168_000, '可以用 toRefs 把每个属性转换成 ref 再解构。']],
      [[240_000, 'Vue 2 使用 Object.defineProperty 实现响应式，无法检测对象新增属性和数组下标的修改；'], [250_000, 'Vue 3 改用 Proxy 解决了这些限制。']],
    ]),
  },
  {
    key: 'vue-computed',
    projectKeys: ['vue'],
    title: 'computed 与 watch 的区别',
    tid: 'bilibili',
    vid: 'BV1Vue3course_2',
    url: 'https://www.bilibili.com/video/BV1Vue3course?p=2',
    chunks: chunks('vue-computed', [
      [[15_000, 'computed 计算属性会根据依赖自动缓存结果，只有依赖发生变化时才会重新计算，'], [22_000, '适合从已有状态派生出新的数据。']],
      [[80_000, 'watch 侦听器用于在数据变化时执行副作用，比如发送网络请求或者写入本地存储。'], [88_000, '它可以拿到新值和旧值。']],
      [[140_000, 'watchEffect 会立即执行一次传入的函数，'], [146_000, '并自动追踪函数里用到的所有响应式数据，不需要手动指定侦听源。']],
      [[205_000, '如果需要侦听对象内部深层属性的变化，要给 watch 传入 deep: true；'], [213_000, '如果希望创建时就执行一次回调，可以设置 immediate: true。']],
    ]),
  },
  {
    key: 'vue-components',
    projectKeys: ['vue'],
    title: '组件通信：props 与 emit',
    tid: 'bilibili',
    vid: 'BV1Vue3course_3',
    url: 'https://www.bilibili.com/video/BV1Vue3course?p=3',
    chunks: chunks('vue-components', [
      [[11_000, '父组件通过 props 向子组件传递数据。'], [16_000, 'props 是单向数据流，子组件不应该直接修改收到的 props。']],
      [[70_000, '子组件想通知父组件时，使用 defineEmits 声明事件，然后调用 emit 触发，'], [78_000, '父组件用 v-on 或 @ 监听这个事件。']],
      [[130_000, '在组件上使用 v-model 本质上是一个语法糖，'], [136_000, '相当于传入 modelValue 这个 prop 并监听 update:modelValue 事件。']],
      [[190_000, '跨越多层组件传值时，可以在祖先组件里用 provide 提供数据，'], [197_000, '在后代组件里用 inject 注入，避免一层层手动传递 props。']],
    ]),
  },
  {
    key: 'ds-hash',
    projectKeys: ['ds'],
    title: 'Hash Tables Explained',
    tid: 'youtube',
    vid: 'hashTables01',
    url: 'https://www.youtube.com/watch?v=hashTables01',
    chunks: chunks('ds-hash', [
      [[4_000, 'A hash table stores key-value pairs in an array.'], [9_000, 'A hash function turns each key into an index, so looking up a value does not require scanning the whole collection.']],
      [[61_000, 'When two keys map to the same index we have a collision.'], [67_000, 'Separate chaining keeps a linked list in each bucket, while open addressing probes for another empty slot.']],
      [[125_000, 'The load factor is the number of stored items divided by the number of buckets.'], [132_000, 'When it grows too large, the table is resized and every entry is rehashed.']],
      [[190_000, 'A good hash function spreads keys uniformly.'], [195_000, 'With a poor hash function many keys collide, and operations degrade from constant time to linear time in the worst case.']],
    ]),
  },
  {
    key: 'ds-bst',
    projectKeys: ['ds'],
    title: 'Binary Search Trees',
    tid: 'youtube',
    vid: 'bstTrees02',
    url: 'https://www.youtube.com/watch?v=bstTrees02',
    chunks: chunks('ds-bst', [
      [[6_000, "In a binary search tree every node's left subtree contains smaller keys and its right subtree contains larger keys."], [13_000, 'This ordering lets search skip half of the remaining tree at each step.']],
      [[72_000, 'Search, insert and delete run in time proportional to the height of the tree.'], [79_000, 'A balanced tree has height log n, but inserting sorted data produces a tree that looks like a linked list.']],
      [[140_000, 'Self-balancing trees such as AVL trees and red-black trees perform rotations'], [146_000, 'after insertions and deletions to keep the height logarithmic.']],
      [[205_000, 'An in-order traversal visits the left subtree, then the node, then the right subtree,'], [211_000, 'which outputs the keys of a binary search tree in sorted order.']],
    ]),
  },
  {
    key: 'net-tcp',
    projectKeys: ['net'],
    title: 'TCP 三次握手与四次挥手',
    tid: 'bilibili',
    vid: 'BV1Netcourse',
    url: 'https://www.bilibili.com/video/BV1Netcourse?p=1',
    chunks: chunks('net-tcp', [
      [[9_000, 'TCP 在传输数据之前要建立连接。'], [14_000, '客户端先发送 SYN，服务器回复 SYN-ACK，客户端再发送 ACK，这个过程就是三次握手。']],
      [[80_000, '之所以需要三次而不是两次，是为了确认双方的发送和接收能力都正常，'], [88_000, '同时防止已经失效的旧连接请求突然到达服务器造成错误连接。']],
      [[150_000, '断开连接需要四次挥手，因为 TCP 是全双工的，每个方向都要单独关闭。'], [158_000, '主动关闭的一方最后会进入 TIME_WAIT 状态，等待 2MSL。']],
      [[220_000, 'TCP 通过序列号、确认应答和超时重传保证可靠传输，'], [228_000, '通过滑动窗口做流量控制，通过慢启动和拥塞避免做拥塞控制。']],
    ]),
  },
  {
    key: 'net-http',
    projectKeys: ['net'],
    title: 'HTTP 与 HTTPS',
    tid: 'bilibili',
    vid: 'BV1Netcourse_2',
    url: 'https://www.bilibili.com/video/BV1Netcourse?p=2',
    chunks: chunks('net-http', [
      [[7_000, 'HTTP 是无状态的请求响应协议。常见的请求方法有 GET、POST、PUT 和 DELETE，'], [15_000, '服务器用状态码表示处理结果，比如 200、404 和 500。']],
      [[70_000, '为了在无状态的协议上记住用户，服务器可以通过 Set-Cookie 让浏览器保存 Cookie，'], [79_000, '之后每次请求都会自动带上它，常用来维持登录会话。']],
      [[140_000, 'HTTPS 是在 HTTP 和 TCP 之间加入了 TLS 加密层。'], [147_000, '握手阶段用非对称加密交换密钥，之后的数据传输使用对称加密，兼顾安全和性能。']],
      [[210_000, '浏览器通过证书验证服务器的身份。'], [216_000, '证书由受信任的证书颁发机构 CA 签发，可以防止中间人攻击伪造网站。']],
    ]),
  },
];

const all = (sourceKey: string) => [0, 1, 2, 3].map((i) => `${sourceKey}#${i}`);

const QUERIES: EvalQuery[] = [
  // exact: a phrase copied from one passage
  { id: 'q01', query: '沿着损失函数梯度的反方向一步步更新参数', categories: ['exact', 'chinese'], relevant: ['ml-linear#1'] },
  { id: 'q02', query: '解构出来的是普通值', categories: ['exact', 'chinese'], relevant: ['vue-reactivity#2'] },
  { id: 'q03', query: 'outputs the keys of a binary search tree in sorted order', categories: ['exact', 'english'], relevant: ['ds-bst#3'] },
  { id: 'q04', query: '主动关闭的一方最后会进入 TIME_WAIT 状态', categories: ['exact', 'mixed'], relevant: ['net-tcp#2'] },

  // keyword
  { id: 'q05', query: '学习率', categories: ['keyword', 'chinese'], relevant: ['ml-linear#1'] },
  { id: 'q06', query: 'sigmoid 函数', categories: ['keyword', 'mixed'], relevant: ['ml-logistic#0'] },
  { id: 'q07', query: 'dropout', categories: ['keyword', 'english'], relevant: ['ml-overfit#3'] },
  { id: 'q08', query: 'toRefs', categories: ['keyword', 'english'], relevant: ['vue-reactivity#2'] },
  { id: 'q09', query: 'load factor', categories: ['keyword', 'english', 'multi-source'], relevant: ['ds-hash#2', 'py-dict#3'] },
  { id: 'q10', query: 'TIME_WAIT', categories: ['keyword', 'english'], relevant: ['net-tcp#2'] },
  { id: 'q11', query: '交叉熵', categories: ['keyword', 'chinese'], relevant: ['ml-logistic#1'] },

  // title: every passage of the lesson is relevant
  { id: 'q12', query: '过拟合与正则化', categories: ['title', 'chinese'], relevant: all('ml-overfit') },
  { id: 'q13', query: 'Binary Search Trees', categories: ['title', 'english'], relevant: all('ds-bst') },
  { id: 'q14', query: 'computed 与 watch 的区别', categories: ['title', 'mixed'], relevant: all('vue-computed') },
  { id: 'q15', query: 'HTTP 与 HTTPS', categories: ['title', 'mixed'], relevant: all('net-http') },

  // paraphrase: same meaning, different wording
  { id: 'q16', query: '为什么训练集准确率很高但测试集效果差', categories: ['paraphrase', 'chinese'], relevant: ['ml-overfit#0'] },
  { id: 'q17', query: '建立 TCP 连接为什么不能只握手两次', categories: ['paraphrase', 'mixed'], relevant: ['net-tcp#1'] },
  { id: 'q18', query: 'how do you keep a search tree from becoming a linked list', categories: ['paraphrase', 'english'], relevant: ['ds-bst#2', 'ds-bst#1'] },
  { id: 'q19', query: '子组件怎么把消息告诉父组件', categories: ['paraphrase', 'chinese'], relevant: ['vue-components#1'] },
  { id: 'q20', query: '网站怎么记住我已经登录了', categories: ['paraphrase', 'chinese'], relevant: ['net-http#1'] },
  { id: 'q21', query: 'what happens when two keys end up in the same bucket', categories: ['paraphrase', 'english', 'multi-source'], relevant: ['ds-hash#1', 'py-dict#1'] },
  { id: 'q22', query: '数据量纲不一致时训练前要先做什么处理', categories: ['paraphrase', 'chinese'], relevant: ['ml-linear#3'] },
  { id: 'q23', query: 'why is inserting sorted keys into a BST slow', categories: ['paraphrase', 'english'], relevant: ['ds-bst#1'] },

  // synonym: a term the passage expresses with a different word
  { id: 'q24', query: '步长设置过大会怎样', categories: ['synonym', 'chinese'], relevant: ['ml-linear#1'] },
  { id: 'q25', query: '代价函数', categories: ['synonym', 'chinese', 'multi-source'], relevant: ['ml-linear#0', 'ml-logistic#1'] },
  { id: 'q26', query: 'dictionary lookup complexity', categories: ['synonym', 'english', 'multi-source'], relevant: ['py-dict#3', 'ds-hash#0', 'ds-hash#3'] },
  { id: 'q27', query: '监听数据变化后执行副作用', categories: ['synonym', 'chinese'], relevant: ['vue-computed#1'] },
  { id: 'q28', query: 'regularisation penalty on weights', categories: ['synonym', 'english'], relevant: ['ml-overfit#1'] },
  { id: 'q29', query: '数字证书由谁发放', categories: ['synonym', 'chinese'], relevant: ['net-http#3'] },

  // plain English / mixed
  { id: 'q30', query: 'rotations in AVL trees', categories: ['english'], relevant: ['ds-bst#2'] },
  { id: 'q31', query: 'separate chaining', categories: ['english', 'keyword'], relevant: ['ds-hash#1'] },
  { id: 'q32', query: 'Vue 3 Proxy 响应式', categories: ['mixed', 'multi-source'], relevant: ['vue-reactivity#0', 'vue-reactivity#3'] },
  { id: 'q33', query: 'mini-batch 梯度下降', categories: ['mixed'], relevant: ['ml-linear#2'] },
  { id: 'q34', query: 'precision 和 recall 怎么取舍', categories: ['mixed'], relevant: ['ml-logistic#3', 'ml-logistic#2'] },
  { id: 'q35', query: 'v-model 语法糖', categories: ['mixed', 'keyword'], relevant: ['vue-components#2'] },

  // multi-source: answers span several lessons
  { id: 'q36', query: '梯度下降', categories: ['multi-source', 'chinese'], relevant: ['ml-linear#1', 'ml-linear#2', 'ml-linear#3', 'ml-logistic#1'] },
  { id: 'q37', query: '哈希冲突 hash collision', categories: ['multi-source', 'mixed'], relevant: ['py-dict#1', 'ds-hash#1', 'ds-hash#3'] },
  { id: 'q38', query: 'O(1) 时间复杂度', categories: ['multi-source', 'mixed'], relevant: ['py-dict#3', 'ds-hash#0', 'ds-hash#3'] },
  { id: 'q39', query: '如何选择超参数和学习率', categories: ['multi-source', 'chinese'], relevant: ['ml-overfit#2', 'ml-linear#1'] },

  // no-answer: nothing in the dataset addresses these
  { id: 'q40', query: '卷积神经网络的池化层有什么作用', categories: ['no-answer', 'chinese'], relevant: [] },
  { id: 'q41', query: 'how does garbage collection work in Java', categories: ['no-answer', 'english'], relevant: [] },
  { id: 'q42', query: 'React useEffect 依赖数组', categories: ['no-answer', 'mixed'], relevant: [] },
  { id: 'q43', query: '区块链共识算法', categories: ['no-answer', 'chinese'], relevant: [] },

  // scoped: the same material seen through different Project scopes
  { id: 'q44', query: '哈希表', scope: ['ds'], categories: ['scoped', 'chinese', 'multi-source'], relevant: ['py-dict#0', 'ds-hash#0'] },
  { id: 'q45', query: '哈希表', scope: ['ml'], categories: ['scoped', 'chinese'], relevant: ['py-dict#0'] },
  { id: 'q46', query: '三次握手', scope: ['vue'], categories: ['scoped', 'no-answer', 'chinese'], relevant: [] },
  { id: 'q47', query: 'collision', scope: ['ml', 'vue'], categories: ['scoped', 'english'], relevant: ['py-dict#1'] },
  { id: 'q48', query: 'watch deep', scope: ['vue', 'net'], categories: ['scoped', 'english'], relevant: ['vue-computed#3'] },
];

export const RETRIEVAL_EVAL_DATASET: EvalDataset = {
  version: DATASET_VERSION,
  projects: PROJECTS,
  sources: SOURCES,
  queries: QUERIES,
};

/** Every chunk key in the dataset, in source order. */
export function datasetChunkKeys(dataset: EvalDataset): string[] {
  return dataset.sources.flatMap((source) => source.chunks.map((chunk) => chunk.key));
}

/** Project keys a query actually searches. */
export function queryScope(dataset: EvalDataset, query: EvalQuery): string[] {
  return query.scope ?? dataset.projects.map((project) => project.key);
}

/**
 * Structural validation: unique ids, labels that reference real chunks
 * reachable within the query's scope, and full category coverage.
 * Returns a list of problems; an empty list means the dataset is usable.
 */
export function validateDataset(dataset: EvalDataset): string[] {
  const problems: string[] = [];
  const projectKeys = new Set(dataset.projects.map((project) => project.key));
  if (projectKeys.size !== dataset.projects.length) problems.push('duplicate project key');

  const chunkOwner = new Map<string, EvalSource>();
  const sourceKeys = new Set<string>();
  const vids = new Set<string>();
  for (const source of dataset.sources) {
    if (sourceKeys.has(source.key)) problems.push(`duplicate source key ${source.key}`);
    sourceKeys.add(source.key);
    const identity = `${source.tid}:${source.vid}`;
    if (vids.has(identity)) problems.push(`duplicate video identity ${identity}`);
    vids.add(identity);
    if (source.projectKeys.length === 0) problems.push(`source ${source.key} has no project`);
    for (const key of source.projectKeys) {
      if (!projectKeys.has(key)) problems.push(`source ${source.key} references unknown project ${key}`);
    }
    source.chunks.forEach((chunk, index) => {
      if (chunk.key !== `${source.key}#${index}`) problems.push(`chunk key ${chunk.key} does not match position`);
      if (chunkOwner.has(chunk.key)) problems.push(`duplicate chunk key ${chunk.key}`);
      if (chunk.cues.length === 0 || chunk.cues.some((cue) => !cue.text.trim())) problems.push(`chunk ${chunk.key} has empty text`);
      chunkOwner.set(chunk.key, source);
    });
  }

  const queryIds = new Set<string>();
  const covered = new Set<QueryCategory>();
  for (const query of dataset.queries) {
    if (queryIds.has(query.id)) problems.push(`duplicate query id ${query.id}`);
    queryIds.add(query.id);
    if (!query.query.trim()) problems.push(`query ${query.id} is empty`);
    query.categories.forEach((category) => covered.add(category));
    const scope = queryScope(dataset, query);
    for (const key of scope) if (!projectKeys.has(key)) problems.push(`query ${query.id} scope has unknown project ${key}`);
    const isNoAnswer = query.categories.includes('no-answer');
    if (isNoAnswer && query.relevant.length > 0) problems.push(`no-answer query ${query.id} has labels`);
    if (!isNoAnswer && query.relevant.length === 0) problems.push(`query ${query.id} has no labels`);
    if (query.categories.includes('scoped') && !query.scope) problems.push(`scoped query ${query.id} has no scope`);
    if (new Set(query.relevant).size !== query.relevant.length) problems.push(`query ${query.id} repeats a label`);
    for (const key of query.relevant) {
      const owner = chunkOwner.get(key);
      if (!owner) {
        problems.push(`query ${query.id} labels unknown chunk ${key}`);
        continue;
      }
      if (!owner.projectKeys.some((projectKey) => scope.includes(projectKey))) {
        problems.push(`query ${query.id} labels ${key}, which is outside its scope`);
      }
    }
  }
  for (const category of REQUIRED_CATEGORIES) {
    if (!covered.has(category)) problems.push(`category ${category} has no queries`);
  }
  return problems;
}
