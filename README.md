# 拖一只框，看懂目标检测的整条指标链。

**指标推导台 · Metric Derivation Desk** —— 一块会「连锁反应」的单屏指标推导台：从 IoU 到 mAP，六个面板共用同一份状态，拖一下框，整条链一起变化。

[![Pages 在线](https://img.shields.io/badge/Pages-%E5%9C%A8%E7%BA%BF-2F7D6D?style=flat-square&labelColor=17231E)](https://dao1023.github.io/IoU/) [![原生 HTML · 零依赖](https://img.shields.io/badge/%E5%8E%9F%E7%94%9F%20HTML-%E9%9B%B6%E4%BE%9D%E8%B5%96-C8553D?style=flat-square&labelColor=17231E)](#local) [![License: MIT](https://img.shields.io/badge/License-MIT-C99A2E?style=flat-square&labelColor=17231E)](LICENSE)

### 🌐 [在线打开：dao1023.github.io/IoU/](https://dao1023.github.io/IoU/)

![指标推导台：在暖纸色的六面板界面里，拖动一只预测框，整条指标链随之更新](assets/screenshot-hero.png)

**这是什么？** 一块开在浏览器里的指标推导台。你不必先背定义：拖动一只猫的预测框，看交集、IoU、TP / FP / FN、Precision / Recall、F1、AP 和 mAP 怎样一环扣一环地变化。六个面板共享同一份状态，左边改一个数，右边整条链都会回答。

**怎么读这块推导台？**

- **先玩一下。** 在 01 里拖框，看 02–06 的账本、曲线和平均分跟着动。
- **想追根究底。** 每个面板的「?」都能打开推导注脚；也可以顺着 01 → 06 读。
- **想先弄懂定义。** 从下面的 60 秒表开始，再读七个小节——每个公式都配了能复算的数字。

> 2023 年，原版还是一个只算 IoU 的纯 HTML 小玩具；2026 年，它长成了一张单屏指标推导台。

## 目录

- [1. 60 秒速览表：六个指标，一句话一个公式](#quick)
- [2. IoU：两个框，到底有多重合？](#iou)
- [3. TP、FP、FN 与 Precision / Recall 的跷跷板](#pr)
- [4. F1：把跷跷板收成一个数](#f1)
- [5. AP：PR 曲线下的面积，别被名字骗](#ap)
- [6. mAP：多类平均与两种 IoU 口径](#map)
- [7. 容易混的地方：七个常见误区](#myths)
- [8. 网站里能玩什么：一块单屏因果推导台](#board)
- [9. 本地打开、目录结构与怎么贡献](#local)
- [10. License](#license)

<a id="quick"></a>

## 1. 60 秒速览表：六个指标，一句话一个公式
刚上手，先看这张表——它是六个概念的「最小可用版本」，后面每一节再展开。

| 指标 | 一句话 | 公式 | 它回答什么问题 |
|---|---|---|---|
| **IoU** | 两个框重叠得有多好 | $\frac{\text{交集面积}}{\text{并集面积}}$ | 「这个预测框和真值框对得上吗？」 |
| **Precision** | 报出来的有多少是对的 | $\frac{TP}{TP+FP}$ | 「模型说是目标的，有多少是真的？」 |
| **Recall** | 该找到的找到了多少 | $\frac{TP}{TP+FN}$ | 「真正的目标，漏掉了多少？」 |
| **F1** | Precision 与 Recall 的调和平均 | $\frac{2PR}{P+R}$ | 「又准又全，一个数打多少分？」 |
| **AP** | PR 曲线下的面积 | $\sum_n (R_n-R_{n-1})\,P_n$ | 「一个类别、扫遍所有置信度，整体如何？」 |
| **mAP** | 所有类别 AP 的平均 | $\frac{1}{N}\sum_{i=1}^{N} AP_i$ | 「整个数据集、多个类别，总体有多强？」 |

这六个词不是六座孤岛，而是一条推导链：

**IoU → τ 阈值 → TP / FP / FN → Precision / Recall → F1 → PR 曲线 → AP → mAP**

![指标关系图：IoU → τ → TP / FP / FN → Precision / Recall → F1 → PR 曲线 → AP → mAP](assets/metrics-map.svg)

*图：[metrics-map.svg](assets/metrics-map.svg) —— 八个概念环节如何连成一条链；站点把这套推导压成六块面板。*

<a id="iou"></a>

## 2. IoU：两个框，到底有多重合？
**IoU（Intersection over Union，交并比）** 是目标检测里最基础的一把尺子，只量一件事：预测框和真值框（ground truth）重叠了多少。

$$
\mathrm{IoU} = \frac{\text{交集面积}}{\text{并集面积}} = \frac{|A \cap B|}{|A \cup B|}
$$

取值在 0 到 1 之间：毫不相交是 0，完全重合是 1，越大越重合。它衡量的是「重叠量占合并量的比例」，与框的绝对大小无关。

**代入默认场景。** 真值框和预测框都是 40×40：交集是 36×32 = 1152，并集是 1600 + 1600 − 1152 = 2048。所以 $\mathrm{IoU} = \frac{1152}{2048} = 0.5625 \approx 0.56$。

**这里算的只是 17 条预测里的一条。** 站点里的猫类有 5 条预测；你拖动的是其中置信度 84 的第 3 条。其余 16 条预测的 IoU 固定，狗、汽车、行人的 AP 也不受影响——这只框只改变猫类的一项命中，再通过猫类 AP 汇入 mAP。

**阈值 τ：多像才算命中？** IoU 本身只是一把尺子，要变成「对 / 错」的判词，还得画一条线。站内的 τ 滑块从 0.30 到 0.90，默认 0.50：**IoU ≥ τ → 判为 TP，IoU < τ → 判为 FP**；没有预测能匹配上的真值算 FN。

> **一句话**：IoU 量的是「两个框有多像」，τ 说「多像才算命中」。

<a id="pr"></a>

## 3. TP、FP、FN 与 Precision / Recall 的跷跷板
拿一个 τ 去核对一批预测，被采纳的预测会落进三本账之一：

- **TP（True Positive，真正例）**：报对了。预测框和某个真值框的 IoU 达标，类别也对。
- **FP（False Positive，假正例）**：多报了。模型说有目标，却没有能对上的真值框（IoU 不够、类别错，或同一个目标已被更高分的预测占走）。
- **FN（False Negative，假负例）**：漏报了。有真值目标，却没有预测框和它匹配。

（True Negative 在检测里很少提：把所有没框的地方都算「没目标」，数量没有意义。）

**Precision（精确率，也叫查准率）** 问：「报出来的这些，有多少是真的？」**Recall（召回率，也叫查全率）** 问：「该找到的目标，被找到了多少？」写成公式就是 $P = \frac{TP}{TP+FP}$、$R = \frac{TP}{TP+FN}$。分子都是 TP；分母一个是「报了的东西」，一个是「该报的东西」。

### 置信度门槛 c：另一个旋钮
模型给每条预测还附了一个置信度分数。站内的 c 滑块从 0 到 100，默认 65：**分数 ≥ c 的预测才被采纳**，参与 TP / FP 统计；低于 c 的预测被丢掉，它们本可匹配到的真值就可能变成 FN。

看猫类这一页的小成绩单（猫一共 3 个真值、5 条预测）：

| c | 猫采纳 | TP | FP | FN | Precision | Recall | F1 |
|:--:|:--:|:--:|:--:|:--:|:--:|:--:|:--:|
| 50 | 5 / 5 | 3 | 2 | 0 | 0.600 | 1.000 | 0.750 |
| 65（默认） | 4 / 5 | 3 | 1 | 0 | 0.750 | 1.000 | 0.857 |
| 85 | 2 / 5 | 1 | 1 | 2 | 0.500 | 0.333 | 0.400 |

17 条预测里，全部类别在这三档 c 下分别采纳 17 / 17、14 / 17、7 / 17 条。把 c 调低，更多预测被采纳，Recall 通常上升，但混进来的 FP 也通常变多，Precision 下降；调高则反过来。这就是 **Precision / Recall 的跷跷板**——两个指标要一起看，不能只挑高的那个报。

> **跷跷板**：c ↓ → 采纳变多、Recall 通常 ↑、Precision 通常 ↓；c ↑ → Precision ↑、Recall ↓。

<a id="f1"></a>

## 4. F1：把跷跷板收成一个数
既想要高 Precision，又想要高 Recall，于是把它们收进一个数：$F_1 = \frac{2PR}{P+R} = \frac{2TP}{2TP+FP+FN}$，其中 $P$、$R$ 分别是 Precision 和 Recall。

F1 是两者的**调和平均**，不是算术平均：谁偏低，它就往谁那边掉。默认成绩单里 P = 0.750、R = 1.000，所以 $F_1 = \frac{2 \times 0.750 \times 1.000}{0.750 + 1.000} = \frac{6}{7} \approx 0.857$。

把 c 调到 50，P = 0.600、R = 1.000，F1 就变成 0.750。谁拖后腿，F1 都会立刻往下掉。如果更看重 Recall，可以用加权版本 $F_\beta = \frac{(1+\beta^2)PR}{\beta^2P+R}$（$\beta>1$ 偏 Recall，$\beta<1$ 偏 Precision）；F1 就是 $\beta=1$ 的那一个。

<a id="ap"></a>

## 5. AP：PR 曲线下的面积，别被名字骗
前面所有指标，都默认你已经选好了一个置信度门槛 c。可模型不是只活在一个 c 上——把所有 c 都扫一遍，才能看到一个类别的全貌。

**PR 曲线**：横轴 Recall，纵轴 Precision。把置信度门槛从高到低扫一遍，每换一档就得到一对 (R, P)，把点连起来就是它。门槛高时只报最稳的，Recall 低、Precision 高；门槛放低，Recall 涨、Precision 通常跌。所以这条曲线一路向右下，还带着锯齿。

**AP（Average Precision，平均精度）** 就是这条曲线下的面积：

$$
AP = \int_0^1 P(R)\,\mathrm{d}R
\;\approx\;
\sum_n (R_n - R_{n-1})\cdot P_n
$$

把 Recall 的每一小段 $(R_n-R_{n-1})$ 乘上对应的 $P_n$，再累加（约定 $R_0=0$）。站内采用 **VOC all-point 插值**：每个点取「它右侧最高的 Precision」，并且只积分到实际达到的最大 Recall。

默认几何、τ = 0.50 时，猫的五条预测按分数从高到低是：

| 预测 | 分数 | IoU | 判定 |
|:--:|:--:|:--:|:--:|
| #1 | 96 | 0.91 | TP |
| #2 | 88 | 0.38 | FP |
| #3（主动预测） | 84 | 0.5625 | TP |
| #4 | 73 | 0.68 | TP |
| #5 | 58 | 0.42 | FP |

all-point 包络在 Recall = 0、1/3、2/3、1 处的 Precision 分别是 1、1、0.75、0.75，所以

$$
AP_{\text{猫}} = \frac{1}{3}(1) + \frac{1}{3}(0.75) + \frac{1}{3}(0.75) = \frac{5}{6} \approx 0.833
$$

> **别被名字骗**：AP 的 Average 不是「把几个 Precision 做算术平均」。它是 PR 曲线下的面积，是对 Recall 轴的加权积分。

**AP 与 c 无关。** c 只是在 PR 曲线上点亮当前工作点；AP 已经把 c 从 0 到 100 扫完了。站点采用 VOC all-point 口径；COCO 的 101 点插值和多 IoU 平均是另一套评测协议，这里只作为背景提一句。

<a id="map"></a>

## 6. mAP：多类平均与两种 IoU 口径
**mAP（mean Average Precision，平均精度均值）** 把每个类别的 AP 再平均：$\mathrm{mAP} = \frac{1}{N}\sum_{i=1}^{N} AP_i$。

默认数据里，四类 AP 分别是猫 $5/6 \approx 0.833$、狗 $0.750$、汽车 $0.917$、行人 $0.556$，于是 $\mathrm{mAP} = \frac{0.833 + 0.750 + 0.917 + 0.556}{4} = \frac{55}{72} \approx 0.764$。

AP 还依赖 IoU 阈值 τ。把 τ 拉到 0.80，框要贴得更准，mAP 会掉到 $1/6 \approx 0.167$；拉到 0.30，四类都能轻松命中，mAP = 1.000。站内只提供一个 τ 滑块，所以它展示的是「当前 τ 下的 mAP」，不是 COCO 的 10 阈值平均。

**两种常见口径。** **mAP@0.5** 只在 IoU ≥ 0.50 时判命中；**mAP@[.50:.95]** 在 0.50、0.55、…、0.95 共 10 个 IoU 阈值上各算一次 mAP，再取平均。后者是 COCO 的主指标，门槛更严，分数通常更低。比较之前先对齐口径——AP / mAP 不是绝对分数，只能同设置、同数据、同协议下比较。

<a id="myths"></a>

## 7. 容易混的地方：七个常见误区
- **❌ Precision vs Accuracy**：Precision 是「报出来的里面对了多少」，Accuracy 是「所有样本里猜对多少」。检测里没意义的 TN 太多，大家只看 Precision / Recall，不谈 Accuracy。
- **❌ AP 是 Precision 的平均**：AP 是 PR 曲线下的**面积**，不是把几个 Precision 做算术平均。别被 Average 这个词带跑。
- **❌ mAP 是「平均准确率」**：它是对每个类别的 AP 取平均（mean），和 accuracy 没有关系。
- **❌ IoU 阈值 τ = 置信度门槛 c**：τ 判「这个框算不算命中」，c 判「这条预测采不采纳」。两个旋钮，别拧混。
- **❌ 同一个真值可以被重复匹配**：检测通常做一对一匹配；站点每类最多认 3 个 TP（对应 3 个真值），所以 Recall 和 AP 都不会超过 1。同一个目标报多个框，多出来的通常算 FP。
- **❌ mAP@0.5 = mAP@[.50:.95]**：前者只在 0.50 下算；后者在 10 个 IoU 阈值上平均。站内是单 τ 演示，不是 COCO 十阈值基准。
- **❌ AP / mAP 可以跨设置比较**：它们依赖 τ、类别数、数据分布和插值协议，只能同口径比较。

<a id="board"></a>

## 8. 网站里能玩什么：一块单屏因果推导台
打开 [dao1023.github.io/IoU/](https://dao1023.github.io/IoU/)，你会看到六块面板排在同一张桌上。它们不是六个分散的小实验，而是同一条推导链的六个阶段：

| 面板 | 你看到什么 | 关键点 |
|---|---|---|
| **01 · 框的重叠** | 拖动、缩放一只猫的预测框，切换五个几何预设 | 这只框的 IoU 是整条链的起点 |
| **02 · 面积账本** | 交集 1152、并集 2048、IoU 0.5625 的面积环形账本 | 看清 IoU 的分子和分母 |
| **03 · 匹配裁决** | τ 滑块、IoU 闸门、TP / FP 盖章 | IoU ≥ τ 才判命中，默认 τ = 0.50 |
| **04 · 猫类成绩单** | P / R / F1、TP / FP / FN、17 条全类预测置信度条（猫类 5 条）、c 滑块 | c 只改变采纳与工作点，不改变 AP |
| **05 · 曲线下的面积** | 四类 PR 曲线、猫类 AP 面积、当前工作点十字 | AP 是面积，不是 Precision 的平均 |
| **06 · 四类平均** | 四类 AP 柱状图与 mAP 公式 | 猫框一动，只波及猫类 AP，再汇入 mAP |

**两个滑块，五个预设。** τ = 0.30–0.90（默认 0.50）决定「多像算命中」；c = 0–100（默认 65）决定「多可信才采纳」。几何预设是「完美命中 / 差一点 / 框太大 / 框太小 / 擦肩而过」。框可以直接拖，也可以拉右下角把手缩放；键盘方向键移动、`Alt` + 方向键缩放、按住 `Shift` 加速、`R` 重置。

每个面板右上角的「?」会打开这一格的推导注脚，不离开页面。桌面端六块面板同屏；窄屏会自动变成 01–06 的阶段标签，一次看一步，状态仍然共用。

![把预测框拖到 τ 以下：猫的 TP 变少，FP / FN 变多，AP 与 mAP 跟着下降](assets/screenshot-causal.png)

把主动框拖到 τ 以下：猫会从 3 TP / 1 FP / 0 FN 变成 **2 TP / 2 FP / 1 FN**，P / R / F1 降到 0.500 / 0.667 / 0.571，猫 AP 降到 0.500，mAP 从 0.764 降到 0.681；狗、汽车、行人的 AP 不变。

*小提示：先看 01 的框，再按 02 → 06 读账本；你也可以只拖框，让整条链自己回答。*

<a id="local"></a>

## 9. 本地打开、目录结构与怎么贡献
### 本地打开
```bash
git clone https://github.com/Dao1023/IoU.git
cd IoU
```

直接双击 `index.html`，用浏览器打开就行（`file://` 也能跑）。没有依赖、没有构建、没有 CDN；想用本地服务器也可以：

```bash
python -m http.server 8000
# 打开 http://localhost:8000
```

改完指标逻辑，顺手跑一遍纯函数测试（14 项，只需 Node）：

```bash
node --test tests/metrics.test.cjs
```

### 目录结构
```text
IoU/
├── index.html              单页站点：六块面板 + 窄屏阶段标签
├── assets/
│   ├── app.js              页面交互与状态渲染
│   ├── style.css           页面样式
│   ├── metrics.js          指标推导引擎（纯函数）
│   ├── favicon.svg         站点图标
│   ├── fonts/
│   │   ├── dm-mono-400.woff2
│   │   ├── dm-mono-500.woff2
│   │   ├── instrument-serif-400.woff2
│   │   ├── instrument-serif-italic-400.woff2
│   │   └── OFL.txt         字体授权（SIL OFL 1.1）
│   ├── metrics-map.svg     README 用的指标关系图
│   ├── screenshot-hero.png        README 首屏截图
│   └── screenshot-causal.png      README 中 τ 以下示例截图
├── tests/
│   └── metrics.test.cjs    指标引擎单元测试
├── LICENSE
└── README.md
```

### 怎么贡献
- 发现错误，或觉得哪句话能讲得更明白：开 [Issue](https://github.com/Dao1023/IoU/issues)，或直接提 PR。
- Fork → 新建分支 → 修改 → 提 PR；一件事一个 PR，标题写清楚改了什么。
- 页面是纯静态的：不引入构建链、第三方库和 CDN，也不要提交 `node_modules`。
- 改公式或数字时请附出处，最好再补一个算得通的数字例子；改指标引擎时请同步补测试。

<a id="license"></a>

## 10. License
本项目以 [MIT License](LICENSE) 开源，Copyright (c) 2023-2026 Dao1023。

页面内打包的 **DM Mono** 与 **Instrument Serif** 字体按 SIL Open Font License 1.1 授权，完整文本见 [assets/fonts/OFL.txt](assets/fonts/OFL.txt)。

---

<sub>指标推导台 · 2023 年从一只 IoU 小玩具出发，2026 年长成一块单屏因果推导台 · [GitHub](https://github.com/Dao1023/IoU) · MIT · 原生 HTML，零依赖</sub>
