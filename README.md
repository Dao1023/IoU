# 把目标检测的指标看明白。

**CV METRICS LAB · 计算机视觉指标图鉴** —— 一张能拖、能玩、能看懂的目标检测指标地图。

[![Pages 在线](https://img.shields.io/badge/Pages-%E5%9C%A8%E7%BA%BF-16a34a?style=flat-square&labelColor=15171c)](https://dao1023.github.io/IoU/)
[![原生 HTML · 零依赖](https://img.shields.io/badge/%E5%8E%9F%E7%94%9F%20HTML-%E9%9B%B6%E4%BE%9D%E8%B5%96-4f6bed?style=flat-square&labelColor=15171c)](#local)
[![License: MIT](https://img.shields.io/badge/License-MIT-d9ff43?style=flat-square&labelColor=15171c)](LICENSE)

### 🌐 [在线地址 → dao1023.github.io/IoU/](https://dao1023.github.io/IoU/)

![CV METRICS LAB 首页：把目标检测的指标看明白](assets/screenshot-hero.png)

**这是什么？** 一份讲目标检测指标的中文科普图鉴。IoU 怎么算？Precision 和 Recall 为什么此消彼长？AP 和 mAP 又在平均什么？每个概念先用一句人话说清，再给一个能代入数字的公式，最后可以到网页上亲手拖一拖。

2023 年，原版还是一个只算 IoU 的纯 HTML 小玩具；2026 年，我们把它重做成了一页可交互的计算机视觉指标图鉴。

---

## 目录

- [1. 60 秒速览表：六个指标，一句话一个公式](#quick)
- [2. IoU：两个框，到底有多重合？](#iou)
- [3. TP、FP、FN 与 Precision / Recall 的跷跷板](#pr)
- [4. F1：把跷跷板收成一个数](#f1)
- [5. AP：PR 曲线下的面积，别被名字骗](#ap)
- [6. mAP：多类平均与两种 IoU 口径](#map)
- [7. 容易混的地方：八个常见误区](#myths)
- [8. 网站里能玩什么：三个互动实验 + 一本词典](#play)
- [9. 本地打开、目录结构与怎么贡献](#local)
- [10. License](#license)

---

<a id="quick"></a>

## 1. 60 秒速览表：六个指标，一句话一个公式

刚上手，先看这张表——它是六个概念的「最小可用版本」。后面每一节再展开。

| 指标 | 一句话 | 公式 | 它回答什么问题 |
|---|---|---|---|
| **IoU** | 两个框重叠得有多好 | $\frac{\text{交集面积}}{\text{并集面积}}$ | 「这个预测框和真值框对得上吗？」 |
| **Precision** | 报出来的有多少是对的 | $\frac{TP}{TP+FP}$ | 「模型说是目标的，有多少是真的？」 |
| **Recall** | 该找到的找到了多少 | $\frac{TP}{TP+FN}$ | 「真正的目标，漏掉了多少？」 |
| **F1** | Precision 与 Recall 的调和平均 | $\frac{2PR}{P+R}$ | 「又准又全，一个数打多少分？」 |
| **AP** | PR 曲线下的面积 | $\sum_{n}(R_n-R_{n-1})\,P_n$ | 「一个类别、扫遍所有阈值，整体如何？」 |
| **mAP** | 所有类别 AP 的平均 | $\frac{1}{N}\sum_{i=1}^{N}AP_i$ | 「整个数据集、多个类别，总体有多强？」 |

这六个词不是六座孤岛，而是一条流水线：

**IoU → 阈值 → TP / FP / FN → Precision / Recall → F1 → PR 曲线 → AP → mAP**

![指标关系图：IoU → 阈值 → TP / FP / FN → Precision / Recall → F1 → PR 曲线 → AP → mAP](assets/metrics-map.svg)

*图：[assets/metrics-map.svg](assets/metrics-map.svg) —— 六个指标如何一环扣一环。*

---

<a id="iou"></a>

## 2. IoU：两个框，到底有多重合？

**IoU（Intersection over Union，交并比）** 是目标检测里最基础的一把尺子。它只量一件事：预测框和真值框（ground truth）重叠了多少。

$$
\mathrm{IoU} = \frac{\text{交集面积}}{\text{并集面积}} = \frac{|A \cap B|}{|A \cup B|}
$$

取值在 0 到 1 之间：两个框毫不相交是 0，完全重合是 1，越大越重合。因为它算的是「重叠量占合并量的比例」，和框的绝对大小无关。

**代入数字。** 站点里的默认场景：真值框和预测框都是 40×40，交叠部分是 36×32 = 1152，并集是 1600 + 1600 − 1152 = 2048。所以

$$
\mathrm{IoU} = \frac{1152}{2048} = 0.5625 \approx 0.56
$$

（这是面积版课堂模型；同一场景下 Precision、Recall、F1 也恰好都是 0.72。第 3 节会换成按预测条数计数的阈值实验室。）

![IoU 实验室：拖动两个框，看交并比与 Precision / Recall / F1 实时变化](assets/screenshot-iou.png)

**阈值：多像才算数？** IoU 本身只是一把尺子，要变成「对 / 错」的判词，还得画一条线。检测评测通常先把预测框和真值框做一对一匹配，再设一个 IoU 阈值：匹配上的预测若 **IoU ≥ 阈值 → 判为 TP**，否则算 FP；没有预测能匹配上的真值算 FN。最常用的阈值是 0.50，但阈值不是物理定律——设成 0.75，同一对框可能就从「命中」变成了「没对上」。所以提到 AP 时不带阈值，等于没说（见第 6 节）。

> **一句话**：IoU 量的是「两个框有多像」，阈值说「多像才算数」。

---

<a id="pr"></a>

## 3. TP、FP、FN 与 Precision / Recall 的跷跷板

拿一个 IoU 阈值去核对模型的一批预测，每个预测（或每个真值目标）都会落进三本账之一：

- **TP（True Positive，真正例）**：报对了。预测框和某个真值框的 IoU 达标，类别也对。
- **FP（False Positive，假正例）**：多报了。模型说有目标，却没有能对上的真值框（IoU 不够或类别错）。
- **FN（False Negative，假负例）**：漏报了。有真值目标，却没有预测框和它匹配。

（True Negative 在检测里很少提：把所有没框的地方都算「没目标」，数量没有意义。）

$$
\text{Precision} = \frac{TP}{TP+FP}
\qquad\qquad
\text{Recall} = \frac{TP}{TP+FN}
$$

**Precision（精确率，也叫查准率）** 问：「报出来的这些，有多少是真的？」**Recall（召回率，也叫查全率）** 问：「该找到的目标，被找到了多少？」分子都是 TP；分母一个是「报了的东西」，一个是「该报的东西」。

### 置信度阈值：另一个旋钮

模型给每条预测还附了一个置信度（confidence）分数。在它上面画的那条线叫**置信度阈值**：阈值以上（线上）的预测才被采纳，参与 TP / FP 统计；阈值以下的预测被丢弃，它们本可匹配到的真值目标就可能变成 FN。

拿网站「阈值实验室」的 17 条预测举例（一共 12 个真目标）：

| 置信度阈值 | 已采纳 | TP | FP | FN | Precision | Recall | F1 |
|:--:|--:|--:|--:|--:|--:|--:|--:|
| 0（全收） | 17 | 12 | 5 | 0 | 0.71 | 1.00 | 0.83 |
| 50（默认） | 12 | 8 | 4 | 4 | 0.67 | 0.67 | 0.67 |
| 58 | 11 | 8 | 3 | 4 | 0.73 | 0.67 | 0.70 |

把置信度阈值调低 → 更多预测被「已采纳」→ TP 通常变多，Recall 上升，但混进来的 FP 也通常变多，Precision 下降。调高则反过来。这就是 **Precision / Recall 的跷跷板**：全收时 Recall = 1.00，Precision 只有 0.71；只报最有把握的几条，Precision 可以很高，Recall 却会跌得很惨。

> **跷跷板**：置信度阈值 ↓ → Recall ↑、Precision 通常 ↓；阈值 ↑ → Precision ↑、Recall ↓。两个指标要一起看，不能只挑高的那个报。

---

<a id="f1"></a>

## 4. F1：把跷跷板收成一个数

既想要高 Precision，又想要高 Recall，于是把它们收进一个数：

$$
F_1 = \frac{2}{\frac{1}{\text{Precision}} + \frac{1}{\text{Recall}}}
= \frac{2 \cdot \text{Precision} \cdot \text{Recall}}{\text{Precision} + \text{Recall}}
= \frac{2TP}{2TP+FP+FN}
$$

F1 是 Precision 和 Recall 的**调和平均**，不是算术平均：谁偏低，它就往谁那边掉。假设一个模型 Precision = 1、Recall = 0.1：算术平均 0.55 看着还行，F1 只有约 0.18。调和平均对短板毫不留情——两个都不差，F1 才会高。

**代入数字。** 默认阈值下 P = R = 0.6667，$F_1 = \frac{2 \times 0.6667 \times 0.6667}{0.6667 + 0.6667} = 0.6667$。

如果更看重 Recall，可以用加权版本 $F_\beta = \frac{(1+\beta^2)PR}{\beta^2P+R}$（$\beta>1$ 偏 Recall，$\beta<1$ 偏 Precision）；F1 就是 $\beta=1$ 的那一个。

---

<a id="ap"></a>

## 5. AP：PR 曲线下的面积，别被名字骗

前面所有指标，都默认你已经选好了一个置信度阈值。可模型不是只活在一个阈值上——把所有阈值都扫一遍，才能看到一个类别的全貌。

**PR 曲线**：横轴 Recall，纵轴 Precision。把置信度阈值从高到低扫一遍，每换一档就得到一对 (R, P)，把点连起来就是它。阈值高时只报最稳的，Recall 低、Precision 高；门槛放低，Recall 涨、Precision 通常跌。所以这条曲线一路向右下，还带着锯齿。

**AP（Average Precision，平均精度）** 就是这条曲线下的面积：

$$
AP = \int_0^1 P(R)\,\mathrm{d}R
\;\approx\;
\sum_n (R_n - R_{n-1})\cdot P_n
$$

把 Recall 的每一小段 $(R_n-R_{n-1})$ 乘上它对应的 $P_n$，再累加（约定 $R_0=0$）。实际实现常见 all-point 插值：每个点取「它右侧最高的 Precision」。

> **别被名字骗**：AP 的 Average 不是「把几个 Precision 做算术平均」。它是 PR 曲线下的面积，是对 Recall 轴的加权积分。

拿「阈值实验室」那 17 条预测扫完所有阈值，全点插值算出 **AP = 0.78**（本页采用 all-point 口径）。一个类别、一个 IoU 阈值、一份数据，才对应一个 AP。不同评测协议的插值细节不同：VOC2007 用 11 点插值，VOC2010+ 常用 all-point，COCO 用 101 点插值；比较之前先对齐口径。

---

<a id="map"></a>

## 6. mAP：多类平均与两种 IoU 口径

**mAP（mean Average Precision，平均精度均值）** 把每个类别的 AP 再平均：

$$
\mathrm{mAP} = \frac{1}{N}\sum_{i=1}^{N} AP_i
$$

**代入数字。** 猫 0.91、狗 0.74、汽车 0.86、行人 0.69：

$$
\mathrm{mAP} = \frac{0.91 + 0.74 + 0.86 + 0.69}{4} = 0.80
$$

AP 还依赖 IoU 阈值，所以 mAP 的后面常跟一个「@」：

- **mAP@0.5**：只在 IoU ≥ 0.50 时判命中，在这个阈值下算各类 AP 再平均。VOC 时代最常用的宽松口径。
- **mAP@[.50:.95]**：COCO 的主指标。在 IoU = 0.50、0.55、0.60、…、0.95 共 10 个阈值上各算一次 mAP，再取平均：

$$
\mathrm{mAP}@[.50:.95] = \frac{1}{10}\sum_{t \in \{0.50,\,0.55,\,\ldots,\,0.95\}} \mathrm{mAP}@t
$$

门槛越严，框要贴得越准，分数通常越低——所以同一条模型，mAP@0.5 一般会高于 mAP@[.50:.95]。

最后记住一句：**AP / mAP 不是绝对分数**。它们依赖 IoU 阈值、类别数和数据分布，只能同设置、同口径下比较。

---

<a id="myths"></a>

## 7. 容易混的地方：八个常见误区

- **❌ Precision vs Accuracy**：Precision 是「报出来的里面对了多少」，Accuracy 是「所有样本里猜对多少」。检测里没意义的 TN 太多，大家只看 Precision / Recall，不谈 Accuracy。
- **❌ AP 是 Precision 的平均**：AP 是 PR 曲线下的**面积**，不是把几个 Precision 做算术平均。别被 Average 这个词带跑。
- **❌ mAP 是「平均准确率」**：它是对每个类别的 AP 取平均（mean），和 accuracy 没有关系。
- **❌ IoU 阈值 = 置信度阈值**：前者判「这个框算不算命中」，后者判「这条预测采不采纳」。两个旋钮，别拧混。
- **❌ mAP@0.5 = mAP@[.50:.95]**：前者只在 IoU 0.50 下算；后者在 .50 到 .95 的 10 个阈值上平均，是 COCO 主指标，分数通常更低。
- **❌ AP / mAP 可以跨设置比较**：它们依赖 IoU 阈值、类别数、数据分布，只能同口径比较。
- **❌ 重复框都算 TP**：同一个目标报了好几个框，通常只认置信度最高的那个 TP，其余算 FP。
- **❌ IoU 和 Dice 是一回事**：$\mathrm{Dice} = \frac{2\,\mathrm{IoU}}{1+\mathrm{IoU}}$。同一个框上，$0 < \mathrm{IoU} < 1$ 时 Dice 总是更大；两者在 0 和 1 处相等。别拿两个数混着比。

---

<a id="play"></a>

## 8. 网站里能玩什么：三个互动实验 + 一本词典

只读文字不过瘾？打开 [dao1023.github.io/IoU/](https://dao1023.github.io/IoU/)。所有读数都是实时算的，纯原生 HTML / CSS / JS，断网也能用。

### 01 · 框上实验室 · IoU

画布上有一真一预测两个框：拖它们移动，拉右下角把手改大小。IoU、Precision、Recall、F1 的读数跟着动，旁边还有 TP / FP / FN 的面积账本和 Dice 关系式。五个预设一键切换：完美命中 / 差一点 / 框太大 / 框太小 / 完全错过。下面的 IoU 阈值滑块（0.05–0.95，默认 0.50）实时显示「IoU ≥ 阈值 → 判为 TP」或「< 阈值 → 判为 FP」。

*小脚注：单框实验室按「重叠面积」记 TP / FP / FN，是面积版课堂模型；真实评测按检测框个数计数。*

### 02 · 阈值实验室 · Precision 与 Recall

固定 17 条预测，一个 0–100 的置信度阈值滑块（默认 50）。动一下：已采纳 k/17、TP / FP / FN 计数、Precision / Recall / F1 大数字、17 根按置信度排好的 ✓/✗ 竖条，还有那张会跟着走的 PR 曲线，全都实时变。按「▶ 自动扫描阈值」，看跷跷板来回摆。默认 50 时 P = R = F1 = 0.67，全点插值 AP = 0.78。

![阈值实验室：拖动置信度阈值，看 Precision、Recall 与 PR 曲线实时变化](assets/screenshot-threshold.png)

### 03 · 分数实验室 · AP 与 mAP

把定义变成看得见的面积：AP 的离散求和公式、上一节数据的 AP = 0.78；四类 AP（猫 0.91 / 狗 0.74 / 汽车 0.86 / 行人 0.69）搭成柱状图，平均得 mAP 0.80。还把 mAP@0.5 与 mAP@[.50:.95] 摆在一起：10 个 IoU 阈值，门槛越严分数越低。

### 04 · 一张关系图

把前面几节压成一张流水线：IoU → 阈值 → TP / FP / FN → Precision / Recall → F1 → PR 曲线 → AP → mAP。旁边是「一句话记住」和常见混淆（比如 Precision vs Accuracy）。

### 05 · 指标词典

按「全部 / 检测 / 分割 / 分类 / 生成」筛选的卡片词典：IoU、Precision、Recall、F1、TP、FP、FN、AP、mAP、mAP@[.50:.95]、Dice、mIoU、Pixel Accuracy、Top-1、Top-5、PSNR、SSIM……每条都有英文名、中文名、公式、一句话和分类标签。

---

<a id="local"></a>

## 9. 本地打开、目录结构与怎么贡献

### 本地打开

```bash
git clone https://github.com/Dao1023/IoU.git
cd IoU
```

然后直接双击 `index.html`，用浏览器打开就行（`file://` 也能跑）。没有依赖、没有构建、没有 CDN；想用本地服务器也可以：

```bash
python -m http.server 8000
# 打开 http://localhost:8000
```

### 目录结构

```text
IoU/
├── index.html              单页站点：三个互动实验 + 关系图 + 词典
├── assets/
│   ├── style.css           页面样式
│   ├── app.js              页面交互
│   ├── metrics.js          指标计算与纯函数
│   ├── favicon.svg         站点图标
│   ├── metrics-map.svg     README 用的指标关系图
│   ├── screenshot-hero.png        README 首屏截图
│   ├── screenshot-iou.png         README IoU 实验室截图
│   └── screenshot-threshold.png   README 阈值实验室截图
├── LICENSE
└── README.md
```

### 怎么贡献

- 发现错误或觉得哪句话能讲得更明白：开 [Issue](https://github.com/Dao1023/IoU/issues)，或直接提 PR。
- Fork → 新建分支 → 修改 → 提 PR，一件事一个 PR，标题写清楚改了什么。
- 页面是纯静态的：不引入构建链、第三方库和 CDN，也不要提交 `node_modules`。
- 改公式或数字时请附出处，最好再补一个算得通的数字例子。
- 新增词典词条请按现有格式：英文 / 中文名 / 公式 / 一句话 / 分类标签。

---

<a id="license"></a>

## 10. License

本项目以 [MIT License](LICENSE) 开源，Copyright (c) 2023-2026 Dao1023。

---

<sub>From a 2023 IoU toy to a 2026 field guide · [GitHub](https://github.com/Dao1023/IoU) · MIT · 原生 HTML，零依赖</sub>
