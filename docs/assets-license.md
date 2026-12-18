# 示例资产来源与许可（Assets）

本仓库随附的 3D 资产分三类，各自来源与许可如下。

## 1. 程序化生成的示例模型（原创，无第三方版权）

位于 `viewer/public/models/`，由仓库内脚本确定性生成（固定随机种子、纯 JS 零依赖）：

| 文件 | 格式 | 内容 | 生成脚本 |
| --- | --- | --- | --- |
| `m2-valve.obj` | OBJ | 手轮闸阀（法兰/阀体/阀盖/阀杆/手轮） | `scripts/gen-m2-samples.mjs` |
| `m2-impeller.stl` | STL | 离心叶轮（轮毂 + 6 片扭转叶片） | 同上 |
| `m2-cabinet.fbx` | FBX 7.4 ASCII | 控制柜（含法线与材质） | 同上 |
| `m2-scan.ply` / `m2-scan.pcd` / `m2-scan.las` | PLY / PCD / LAS | 储罐与堆场扫描点云样例 | 同上 |
| `wp-*.glb` | glTF | 数字水厂示例模型（校园/泵/池/管等） | `tools/gen-sample-glb.mjs` |
| `duck.glb` | glTF | 经典测试模型（用于模型加载验证） | 第三方示例，来源见 `samples/m2/SOURCES.md` |

许可：与仓库源码一致，**Apache-2.0**。

## 2. CAD 离线转换输入（第三方，仅作夹具）

`samples/m2/cad/` 下的 `cube.stp` 与 `cube-10x10.igs` 来自 `occt-import-js`（LGPL-2.1）仓库自带的公开测试模型，
文件内 `source.txt` 记录了 GrabCAD 出处；仓库里只保留由 `tools/convert-cad.mjs` 生成的 GLB 成品。

## 3. 多层厂房示例（脱敏后公开）

| 文件 | 说明 |
| --- | --- |
| `viewer/public/scenes/plant-factory-demo.scene.json` | 六层生产厂房分层数字孪生示例场景（脱敏版） |
| `viewer/public/models/plant-floor-f1..f6.glb` | 各楼层几何（楼板 / 外墙 / 隔墙 / 设备） |
| `viewer/public/models/plant-roof.glb` | 屋顶 |

**脱敏方式**（工具随仓库提供，可复现）：

```bash
node tools/sanitize-glb.mjs   --in <原始.glb> --out <公开.glb> --strip-prefix JJ_ --strip-text
node tools/sanitize-scene.mjs --in <原始.scene.json> --out <公开.scene.json>
node tools/check-public-assets.mjs   # 自检：公开资产不得残留内部标识
```

处理内容：

1. **命名去前缀**：内部对象前缀（如 `JJ_`）统一剥离，改为通用命名；
2. **移除烘焙文字**：删除铭牌 / 工艺标签网格及其节点、材质（几何中烘焙的文字无法二次编辑，只能移除）；
3. **移除标识牌支架**：清掉失去文字的空铭牌框与立柱；
4. **场景改写**：场景 id、标题、描述、metadata（作者、图纸来源、模型清单）、节点名与楼层工艺描述全部改写为通用表述；
5. **自检**：CI 的 `ci.yml` 会执行 `tools/check-public-assets.mjs`，命中内部标识即失败。

原始资产（未脱敏版本）**不随仓库分发**，仅保留在本地并由 `.gitignore` 排除。

许可：随仓库以 **Apache-2.0** 发布。

## 纹理

`viewer/public/assets/textures/` 下的贴图为程序化生成（Canvas 绘制后导出 PNG），无第三方版权。
`viewer/public/assets/library/uploads/` 为用户上传目录，**不入库**。
