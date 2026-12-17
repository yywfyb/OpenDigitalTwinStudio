# M2 模型格式样例来源与许可说明

本目录存放 M2「模型格式扩展」的原始样例与来源记录；可直接被 Viewer / Studio 引用的成品位于
`viewer/public/models/m2-*`（由 `npm run samples:m2` 生成，可重复、确定性）。

## 自造样例（本项目原创，无第三方版权）

由 `scripts/gen-m2-samples.mjs`（几何/点云生成逻辑在 `scripts/m2-samples-lib.mjs`）程序化生成，
固定随机种子、纯 JS 零依赖，不包含任何外部资产：

| 成品文件（viewer/public/models/） | 格式 | 内容 | 生成函数 |
| --- | --- | --- | --- |
| `m2-valve.obj` | Wavefront OBJ（文本，三角面） | 手轮闸阀：法兰 + 阀体 + 阀盖 + 阀杆 + 手轮（环面 + 4 辐条） | `makeObjSample()` |
| `m2-impeller.stl` | STL 二进制 | 离心叶轮：轮毂 + 6 片扭转叶片 | `makeStlSample()` |
| `m2-cabinet.fbx` | FBX 7.4 ASCII（纯文本） | 控制柜：柜体 + 4 支脚 + 门板/把手/屏幕 + 顶部指示灯柱；含 `LayerElementNormal` 与 `CabinetPaint` 材质 | `makeFbxSample()` |
| `m2-scan.ply` | PLY ASCII（18,000 点） | 储罐外壁 + 拱顶扫描点云（x y z red green blue，高程色带 + 噪声） | `makePlySample()` |
| `m2-scan.pcd` | PCD v0.7 binary（12,000 点） | 螺旋盘管扫描点云（FIELDS x y z rgb，铜色渐变） | `makePcdSample()` |
| `m2-scan.las` | LAS 1.2，点格式 2（14,000 点，RGB） | 堆场地形 + 立式储罐扫描（scale 0.001 m，offset 0） | `makeLasSample()` |

坐标约定：Y 轴向上、单位为米（与场景单位一致）。

## 开源 CAD 样例（离线转换输入）

| 原始文件（samples/m2/cad/） | 获取来源 | 上游出处（随包 source.txt） | 转换命令 | 成品（viewer/public/models/） |
| --- | --- | --- | --- | --- |
| `cube.stp` | npm 包 `occt-import-js@0.0.23` 内 `test/testfiles/simple-basic-cube/cube.stp`（上游仓库 https://github.com/kovacsv/occt-import-js） | https://grabcad.com/library/simple-basic-cube | `node tools/convert-cad.mjs samples/m2/cad/cube.stp viewer/public/models/m2-cad-step.glb --up z --scale 0.006` | `m2-cad-step.glb`（1 网格 / 12 三角面 / 橙色） |
| `cube-10x10.igs`（原名 `Cube 10x10.igs`） | npm 包 `occt-import-js@0.0.23` 内 `test/testfiles/cube-10x10mm/Cube 10x10.igs` | https://grabcad.com/library/cube-10x10x10mm-1 | `node tools/convert-cad.mjs samples/m2/cad/cube-10x10.igs viewer/public/models/m2-cad-iges.glb --up y --scale 0.16` | `m2-cad-iges.glb`（1 网格 / 12 三角面 / 灰蓝默认色） |

说明：

- 两个 CAD 原始文件是 occt-import-js 仓库自带的公开测试模型（文件内 `source.txt` 记录了 GrabCAD 出处），仅作为离线转换 CLI 的输入与 E2E 夹具使用；`viewer/public/models/` 中只放本工具生成的 GLB（不含 occt 代码）。
- `cube.stp` 建模为 Z-up、单位约 0.1 mm（包围盒 300×300×300），故 `--up z --scale 0.006` → 1.8 m 立方体落在 y=0 地面；
  `Cube 10x10.igs` 为 Y-up、10 mm 立方体（包围盒 10），故 `--up y --scale 0.16` → 1.6 m。

## 工具链许可

- `@babylonjs/core` / `@babylonjs/loaders` 9.39.0：Apache-2.0（glTF、OBJ、STL、FBX 内置 loader，运行时依赖）。
- `occt-import-js` 0.0.23：LGPL-2.1（OpenCASCADE WASM）。仅在根目录作为 `devDependencies`，由命令行脚本 `tools/convert-cad.mjs` 独立进程调用，**不进入** viewer / studio / mcp 的构建产物与运行时 bundle。
- 点云 PLY / PCD / LAS 解析：本项目自研轻量解析器（`viewer/src/runtime/pointcloudParse.js`），零第三方依赖、MIT 项目代码。
