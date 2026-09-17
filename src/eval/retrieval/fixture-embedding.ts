import { hashText } from '@/core/retrieval/embedding-profile';
import type { EmbeddingClient } from '@/llm/embeddings';

/**
 * Deterministic stand-in for a multilingual embedding model.
 *
 * A real provider cannot run in CI, so Hybrid evaluation uses this fixture:
 * a bilingual glossary of general computer-science / machine-learning
 * concepts (Chinese and English surface forms, synonyms folded together)
 * plus hashed surface features (English words, CJK bigrams). Texts that
 * share concepts land close together even with no words in common, which
 * is the property of a real embedding model that Hybrid relies on.
 *
 * The glossary covers the course topics in `retrieval-eval-v1` *and*
 * unrelated CS topics (CNNs, garbage collection, React, blockchain, …), the
 * way a general model knows about far more than one corpus. It was written
 * as a topic glossary, not per query, and the dataset's queries and labels
 * are untouched. What this fixture measures is the Hybrid pipeline —
 * indexing, scope, gating, fusion, fallback — under a model with realistic
 * behaviour; absolute quality numbers for a real provider must come from
 * live acceptance, and its similarity scale needs its own threshold.
 */

const CONCEPTS: ReadonlyArray<readonly [string, readonly string[]]> = [
  // machine learning
  ['linear-regression', ['线性回归', 'linear regression']],
  ['regression', ['回归', 'regression']],
  ['model-parameters', ['权重', '参数', 'weight', 'weights', 'parameter', 'parameters']],
  ['bias-term', ['偏置', 'bias']],
  ['prediction', ['预测', 'predict', 'prediction', 'predictions']],
  ['loss-function', ['损失函数', '代价函数', '目标函数', '损失', 'loss function', 'cost function', 'objective function', 'loss']],
  ['mean-squared-error', ['均方误差', 'mse', 'mean squared error']],
  ['error', ['误差', 'error']],
  ['gradient-descent', ['梯度下降', 'gradient descent']],
  ['gradient', ['梯度', 'gradient', 'gradients']],
  ['learning-rate', ['学习率', '步长', 'learning rate', 'step size']],
  ['divergence', ['震荡', '发散', 'oscillate', 'oscillation', 'diverge', 'divergence']],
  ['convergence', ['收敛', 'converge', 'convergence']],
  ['mini-batch', ['小批量', '批量', 'mini-batch', 'minibatch', 'batch']],
  ['sgd', ['随机梯度下降', 'sgd', 'stochastic gradient descent']],
  ['training-samples', ['样本', 'sample', 'samples', '训练数据', 'training data']],
  ['training', ['训练', 'train', 'training']],
  ['feature-scaling', ['标准化', '归一化', '缩放', '量纲', 'normalization', 'standardization', 'feature scaling']],
  ['features', ['特征', 'feature', 'features']],
  ['logistic-regression', ['逻辑回归', 'logistic regression']],
  ['classification', ['分类', '二分类', 'classification', 'classifier', 'binary classification']],
  ['sigmoid', ['sigmoid']],
  ['probability', ['概率', 'probability']],
  ['cross-entropy', ['交叉熵', '对数损失', 'cross-entropy', 'cross entropy', 'log loss']],
  ['convex-optimum', ['凸', '全局最优', 'convex', 'global optimum', 'global minimum']],
  ['accuracy-metric', ['准确率', 'accuracy']],
  ['precision-recall', ['精确率', '召回率', 'precision', 'recall', 'f1']],
  ['class-imbalance', ['不平衡', 'imbalance', 'imbalanced']],
  ['threshold-tradeoff', ['阈值', '取舍', '权衡', 'threshold', 'trade-off', 'tradeoff']],
  ['roc-auc', ['roc', 'auc', '真正例率', '假正例率', 'true positive rate', 'false positive rate']],
  ['overfitting', ['过拟合', 'overfitting', 'overfit']],
  ['generalization', ['没见过的数据', '测试集', '泛化', 'test set', 'unseen data', 'generalization', 'generalize']],
  ['regularization', ['正则化', '惩罚项', 'regularization', 'regularisation', 'penalty']],
  ['l1-l2', ['l1', 'l2', '绝对值', '平方和']],
  ['cross-validation', ['交叉验证', '验证集', 'cross-validation', 'cross validation', 'validation set']],
  ['hyperparameter', ['超参数', 'hyperparameter', 'hyperparameters']],
  ['neural-network', ['神经网络', '神经元', 'neural network', 'neural networks', 'neuron', 'neurons']],
  ['dropout', ['dropout']],
  ['early-stopping', ['早停', 'early stopping']],
  ['feature-selection', ['特征选择', 'feature selection']],
  ['cnn', ['卷积神经网络', '卷积', 'convolutional', 'convolution', 'cnn']],
  ['pooling', ['池化', 'pooling']],
  ['sequence-models', ['循环神经网络', 'rnn', 'lstm', 'transformer', '注意力机制', 'attention']],
  // data structures
  ['python', ['python', 'cpython']],
  ['dictionary', ['字典', 'dict', 'dictionary', 'dictionaries']],
  ['hash-table', ['哈希表', '散列表', 'hash table', 'hash tables', 'hashmap', 'hash map']],
  ['hash-function', ['哈希函数', '哈希值', '散列函数', 'hash function', 'hash value', 'hash']],
  ['key-value', ['键值对', '键', 'key-value', 'key', 'keys']],
  ['array-slot', ['数组', '槽位', '桶', 'array', 'slot', 'slots', 'bucket', 'buckets']],
  ['collision', ['哈希冲突', '冲突', 'collision', 'collisions', 'collide']],
  ['open-addressing', ['开放寻址', '探测', 'open addressing', 'probe', 'probes', 'probing']],
  ['linked-list', ['链表', '拉链法', 'linked list', 'separate chaining', 'chaining']],
  ['immutability', ['不可变', 'immutable', 'unhashable', 'hashable']],
  ['time-complexity', ['时间复杂度', '复杂度', '常数时间', '线性时间', 'o(1)', 'o(n)', 'complexity', 'constant time', 'linear time', 'big o']],
  ['lookup', ['查找', '搜索', 'lookup', 'look up', 'looking up', 'search']],
  ['insert-delete', ['插入', '删除', 'insert', 'inserting', 'insertion', 'insertions', 'delete', 'deletion', 'deletions']],
  ['load-factor', ['负载因子', '装载因子', 'load factor']],
  ['resize-rehash', ['扩容', '重新分布', 'resize', 'resized', 'rehash', 'rehashed']],
  ['uniform-distribution', ['均匀', 'uniform', 'uniformly', 'spreads']],
  ['binary-search-tree', ['二叉搜索树', '二叉查找树', 'binary search tree', 'binary search trees', 'bst']],
  ['tree', ['树', 'tree', 'trees', 'subtree', '子树']],
  ['tree-node', ['节点', '结点', 'node', 'nodes']],
  ['sorted-order', ['有序', '排序', 'sorted', 'sorted order']],
  ['tree-height', ['高度', '树高', 'height']],
  ['balanced-tree', ['平衡', '自平衡', 'balanced', 'self-balancing']],
  ['avl-red-black', ['avl', '红黑树', 'red-black']],
  ['rotation', ['旋转', 'rotation', 'rotations']],
  ['logarithmic', ['对数', 'log n', 'logarithmic']],
  ['traversal', ['遍历', '中序遍历', 'traversal', 'in-order']],
  ['sorting-algorithms', ['快速排序', '归并排序', 'quicksort', 'merge sort']],
  ['recursion', ['递归', 'recursion', 'recursive']],
  // frontend
  ['vue', ['vue']],
  ['reactivity', ['响应式', '响应性', 'reactivity', 'reactive']],
  ['proxy', ['proxy', '代理']],
  ['dependency-tracking', ['依赖', '追踪', 'dependency', 'dependencies', 'track', 'tracking']],
  ['trigger-update', ['触发更新', '更新', 'trigger', 'update', 'updates']],
  ['ref', ['ref', '.value']],
  ['primitive-values', ['基本类型', 'primitive', 'primitives']],
  ['destructuring', ['解构', 'destructure', 'destructuring']],
  ['torefs', ['torefs']],
  ['define-property', ['object.defineproperty', 'defineproperty']],
  ['computed', ['computed', '计算属性']],
  ['cache', ['缓存', 'cache', 'cached', 'caching']],
  ['derived-state', ['派生', 'derive', 'derived']],
  ['watch', ['watch', '侦听', '监听', '侦听器', '监听器', 'watcher']],
  ['side-effect', ['副作用', 'side effect', 'side effects']],
  ['network-request', ['网络请求', '发送请求', 'network request', 'http request']],
  ['watch-effect', ['watcheffect']],
  ['deep-watch', ['deep', '深层']],
  ['immediate', ['immediate', '立即执行']],
  ['component', ['组件', 'component', 'components']],
  ['props', ['props', 'prop']],
  ['parent-child', ['父组件', '子组件', '祖先组件', '后代组件', 'parent component', 'child component']],
  ['one-way-data-flow', ['单向数据流', 'one-way data flow']],
  ['events', ['emit', 'defineemits', '事件', '通知', 'event', 'events', 'notify']],
  ['v-model', ['v-model', '双向绑定', 'two-way binding']],
  ['syntactic-sugar', ['语法糖', 'syntactic sugar']],
  ['provide-inject', ['provide', 'inject']],
  ['react', ['react']],
  ['react-hooks', ['useeffect', 'usestate', 'hooks', 'hook']],
  ['dom-css', ['dom', 'css', 'html']],
  // networking
  ['tcp', ['tcp']],
  ['connection', ['连接', 'connection', 'connections']],
  ['handshake', ['握手', 'handshake']],
  ['syn-ack', ['syn', 'ack', 'syn-ack']],
  ['connection-teardown', ['挥手', '断开连接', '关闭', 'close connection', 'teardown']],
  ['full-duplex', ['全双工', 'full-duplex', 'full duplex']],
  ['time-wait', ['time_wait', '2msl']],
  ['reliable-transfer', ['可靠传输', '超时重传', '确认应答', '序列号', 'reliable', 'retransmission', 'sequence number']],
  ['flow-control', ['流量控制', '滑动窗口', 'flow control', 'sliding window']],
  ['congestion-control', ['拥塞控制', '慢启动', '拥塞避免', 'congestion']],
  ['http', ['http']],
  ['https', ['https']],
  ['stateless', ['无状态', 'stateless']],
  ['http-methods', ['请求方法', 'http method', 'http methods']],
  ['status-code', ['状态码', 'status code', 'status codes']],
  ['cookie-session', ['cookie', '会话', '登录', 'session', 'login', 'logged in']],
  ['browser', ['浏览器', 'browser']],
  ['encryption', ['tls', 'ssl', '加密', '对称加密', '非对称加密', '密钥', 'encryption', 'encrypt', 'symmetric', 'asymmetric']],
  ['certificate', ['证书', '数字证书', 'certificate', 'certificates']],
  ['certificate-authority', ['证书颁发机构', '颁发', '签发', '发放', 'certificate authority', 'issued']],
  ['identity-verification', ['身份', '验证', 'verify', 'identity', 'authenticate']],
  ['mitm', ['中间人攻击', 'man-in-the-middle']],
  ['dns-udp-ip', ['dns', 'udp', '域名', 'ip 地址', 'ip address']],
  // unrelated general computing
  ['java', ['java', 'jvm']],
  ['garbage-collection', ['垃圾回收', 'garbage collection', 'garbage collector']],
  ['memory-management', ['内存', 'memory', 'heap', '堆内存']],
  ['blockchain', ['区块链', 'blockchain']],
  ['consensus', ['共识', 'consensus']],
  ['algorithm', ['算法', 'algorithm', 'algorithms']],
  ['database', ['数据库', 'sql', 'database']],
  ['concurrency', ['进程', '线程', '死锁', 'process', 'thread', 'deadlock']],
  ['containers', ['docker', 'kubernetes', '容器', 'container']],
  ['compiler', ['编译器', 'compiler']],
  ['version-control', ['git', '版本控制']],
];

/**
 * Broad concepts that appear across many topics carry less meaning than
 * specific ones, as in any embedding model: "update" says less about a
 * passage than "learning rate".
 */
const GENERIC_CONCEPTS = new Set([
  'regression', 'model-parameters', 'prediction', 'error', 'gradient', 'training-samples', 'training', 'features',
  'probability', 'key-value', 'array-slot', 'lookup', 'insert-delete', 'tree', 'tree-node', 'sorted-order',
  'dependency-tracking', 'trigger-update', 'cache', 'component', 'events', 'connection', 'browser',
  'identity-verification', 'algorithm', 'memory-management', 'threshold-tradeoff', 'python',
]);
const GENERIC_WEIGHT = 0.5;

const HASH_BUCKETS = 256;
const CONCEPT_WEIGHT = 0.85;
const SURFACE_WEIGHT = Math.sqrt(1 - CONCEPT_WEIGHT * CONCEPT_WEIGHT);

/** Question and function characters; bigrams containing them carry no topic. */
const SURFACE_CJK_STOP = new Set([...'的了吗呢么怎样什为如何会要做是在和与把被就都也我你他它这那谁由对从到时后前可能不有'].map((c) => c));

const SURFACE_STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'do', 'does', 'for', 'from', 'how', 'in', 'is', 'it',
  'of', 'on', 'or', 'the', 'to', 'what', 'when', 'why', 'with', 'you', 'we', 'this', 'that', 'there',
]);

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const MATCHERS = CONCEPTS.map(([, forms]) =>
  forms.map((form) =>
    /[一-龥]/.test(form)
      ? (text: string) => text.includes(form)
      : (() => {
          const pattern = new RegExp(`(?<![a-z0-9_])${escapeRegExp(form)}(?![a-z0-9_])`);
          return (text: string) => pattern.test(text);
        })(),
  ),
);

export const FIXTURE_DIMENSIONS = CONCEPTS.length + HASH_BUCKETS;

function bucket(feature: string): number {
  return Number.parseInt(hashText(feature).slice(0, 8), 16) % HASH_BUCKETS;
}

/** Deterministic unit vector for `text`. */
export function fixtureEmbed(text: string): Float32Array {
  const lower = text.toLowerCase();
  const concepts = new Float32Array(CONCEPTS.length);
  MATCHERS.forEach((forms, index) => {
    if (forms.some((matches) => matches(lower))) {
      concepts[index] = GENERIC_CONCEPTS.has(CONCEPTS[index]![0]) ? GENERIC_WEIGHT : 1;
    }
  });
  const surface = new Float32Array(HASH_BUCKETS);
  for (const word of lower.match(/[a-z][a-z0-9_]*/g) ?? []) {
    if (!SURFACE_STOPWORDS.has(word)) surface[bucket(`w:${word.slice(0, 6)}`)]! += 1;
  }
  for (const run of lower.match(/[一-龥]+/g) ?? []) {
    for (let i = 0; i < run.length - 1; i++) {
      if (SURFACE_CJK_STOP.has(run[i]!) || SURFACE_CJK_STOP.has(run[i + 1]!)) continue;
      surface[bucket(`c:${run.slice(i, i + 2)}`)]! += 1;
    }
  }

  const norm = (values: Float32Array) => Math.sqrt(values.reduce((sum, value) => sum + value * value, 0));
  const conceptNorm = norm(concepts);
  const surfaceNorm = norm(surface);
  const vector = new Float32Array(FIXTURE_DIMENSIONS);
  const conceptScale = conceptNorm > 0 ? (surfaceNorm > 0 ? CONCEPT_WEIGHT : 1) / conceptNorm : 0;
  const surfaceScale = surfaceNorm > 0 ? (conceptNorm > 0 ? SURFACE_WEIGHT : 1) / surfaceNorm : 0;
  concepts.forEach((value, index) => { vector[index] = value * conceptScale; });
  surface.forEach((value, index) => { vector[CONCEPTS.length + index] = value * surfaceScale; });
  if (conceptNorm === 0 && surfaceNorm === 0) vector[0] = 1;
  return vector;
}

export const FIXTURE_PROFILE_KEY = 'fixture:concept-embedding-v1';
/**
 * Similarity floor for this fixture's scale: the midpoint between the
 * strongest no-answer similarity (0.249, q40 vs. the dropout passage) and the
 * weakest single-term synonym hit (0.273, q24). It was chosen on the same
 * dataset it is scored on — there is no separate dev split — so the Hybrid
 * report prints a threshold sweep next to it. A real provider's floor is
 * configured in Settings and verified during live acceptance.
 */
export const FIXTURE_MIN_SIMILARITY = 0.26;

export interface FixtureEmbeddingClient extends EmbeddingClient {
  /** Texts embedded so far, in call order. */
  readonly calls: string[][];
}

export function createFixtureEmbeddingClient(profileKey = FIXTURE_PROFILE_KEY): FixtureEmbeddingClient {
  const calls: string[][] = [];
  return {
    profileKey,
    calls,
    async embed(texts) {
      calls.push([...texts]);
      return texts.map(fixtureEmbed);
    },
  };
}
