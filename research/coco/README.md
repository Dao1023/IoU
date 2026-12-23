# 冻结的真实数据切片（COCO val2017，前 500 张，8 类）

本站的 `assets/metrics-data.js` 不是手写样例，而是由真实 COCO 标注 + 真实 torchvision
检测器输出冻结而来。本目录保存生成脚本与清单，任何人可以按同一流程重新生成同一份数据。

## 来源

| 项 | 值 |
| --- | --- |
| 数据集 | COCO val2017（`instances_val2017.json`，5000 张 / 36781 条标注 / 80 类） |
| 标注下载 | <http://images.cocodataset.org/annotations/annotations_trainval2017.zip> |
| 标注 SHA-256 | `e8c7f7908f1d7278341fae127d0da654f102f11bd7b21d8aeefa635b8c810b6f` |
| 图片下载 | <http://images.cocodataset.org/val2017/{file_name}>（`http`，`https` 证书链有问题） |
| 数据集主页 | <https://cocodataset.org/#download> |
| 下载日期 | 2026-12-23（500 张，80,882,315 字节） |
| 许可 | 标注 CC BY 4.0；图片版权归各自 Flickr 作者，见 `activeImage.flickrUrl` / 官方 `flickr_url` |

## 切片规则

- `images` 按 `image_id` 升序排序，取前 500 张（`000000000139` … `000000056545`）。
- 只保留 8 个常见类别，顺序即页面展示顺序：
  `person`(人)、`car`(汽车)、`chair`(椅子)、`bottle`(瓶子)、`book`(书)、`cup`(杯子)、
  `dining_table`(餐桌)、`bowl`(碗)。
- GT 只取 `iscrowd == 0` 的实例，bbox 保持原图像素坐标（`x,y,w,h`）。
- 预测来自 `torchvision.models.detection.fasterrcnn_resnet50_fpn_v2`
  （`FasterRCNN_ResNet50_FPN_V2_Weights.DEFAULT`），CPU、单图前向、默认后处理，
  原始 `outputs[0]` 不做分数或框的调整；仅保留上述 8 类的检测。

## 计数（权威值，测试与页面均以它为准）

| 类别 | GT（iscrowd=0） | 预测 |
| --- | ---: | ---: |
| person | 1069 | 3233 |
| car | 167 | 731 |
| chair | 197 | 1142 |
| bottle | 116 | 579 |
| book | 109 | 805 |
| cup | 108 | 430 |
| dining_table | 82 | 606 |
| bowl | 60 | 389 |
| **合计** | **1908** | **7915** |

另有 30 条 `iscrowd=1` 标注被跳过；365/500 张图至少含一个目标类别。

## 教学案例（页面默认打开的那一个）

- 图片：`000000050380.jpg`（COCO `image_id = 50380`，640×427，COCO 许可 3）。
- 预测：#7049，`person`，原始分数 0.9985（页面 0–100 分制 99.85）。
- 匹配 GT：#783，像素 IoU **0.6634**（0–100 画布上 0.6635，同一线性变换保序）。
- 选择理由：高分检测、真实但在 τ=0.5 下仍是可解释的 TP（框偏大），单人主体、画面干净。
  这是教学案例，不参与任何分数口径调整。

## 复现

原始 COCO 图片 / 标注 / `predictions_raw.json` 不入库。数据目录默认与脚本同目录，
也可以显式指定；仓库内这份脚本会自动指向旁边的数据目录：

```bash
python research/coco/build_real_slice.py                 # 下载 + 推理 + 构建，约 22 分钟（CPU）
python research/coco/build_real_slice.py --stage download
python research/coco/build_real_slice.py --stage infer
python research/coco/build_real_slice.py --stage build   # 只重写 metrics-data.js / manifest.json
```

可选参数：`--workers`（图片下载线程）、`--data-dir`（原始数据目录）、
`--active-pred-id`（覆盖教学案例，会校验 IoU 0.55–0.75 与 GT 面积 2–40%）。

## 本目录文件

- `build_real_slice.py`：唯一构建脚本（下载、推理、构建、清单）。
- `manifest.json`：切片规则、全部计数、哈希、每张图片尺寸/字节数、active 选择依据。
- 生成物在仓库根：`assets/metrics-data.js`（956,183 字节，
  sha256 `88b38353401559a5a671631725e065e0f66ff2c00be781d91551a24857892f3d`）、
  `assets/active-photo.jpg`（34,503 字节）。
