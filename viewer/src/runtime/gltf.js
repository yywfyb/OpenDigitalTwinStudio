// 兼容层（M2 起模型加载/实例化统一收敛到 ./models.js）
// 保留旧导出名，供既有 Studio/Runtime 代码与测试脚本平滑迁移；新代码请直接 import './models.js'。
export {
  preloadModels as preloadGltfModels,
  instantiateModelNode as instantiateGltfNode,
  hasModel as hasGltf,
  modelError as gltfFailed,
  gltfUrlsOf,
  MESH_MODEL_KINDS,
  MODEL_KINDS,
  isModelKind,
  modelDefsOf,
  modelUrlsOf,
  hasModel,
  modelError,
} from './models.js';
