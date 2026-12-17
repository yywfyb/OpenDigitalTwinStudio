// 官方 3D 编辑器适配层：Inspector / NME / NPE。
// 约定：
// - 所有 @babylonjs/*-editor 包只在本文件内动态 import；业务代码不直接依赖编辑器 API。
// - 编辑器包体积大（1.8~2.5MB），只有打开对应面板时才会加载独立 chunk。
// - Runtime 不引用本模块，保证播放端零编辑器代码。
// - NME / NPE 均为 UMD（内部自带 React），挂载到传入的 hostElement；关闭由宿主清空容器。

export async function openInspector(scene, containerElement, options = {}) {
  const { ShowInspector } = await import('@babylonjs/inspector');
  containerElement.replaceChildren();
  const token = ShowInspector(scene, {
    containerElement,
    layoutMode: 'overlay',
    autoResizeEngine: false,
    ...options,
  });
  let disposed = false;
  return {
    token,
    dispose: async () => {
      if (disposed) return;
      disposed = true;
      try { await token.dispose(); } catch { /* 已释放 */ }
      containerElement.replaceChildren();
    },
  };
}

export async function openNodeMaterialEditor({ scene, nodeMaterial = null, hostElement, onSave, onError }) {
  const [{ NodeEditor }, { NodeMaterial }] = await Promise.all([
    import('@babylonjs/node-editor'),
    import('@babylonjs/core/Materials/Node/nodeMaterial.js'),
  ]);
  let material = null;
  if (nodeMaterial && typeof nodeMaterial === 'object') {
    try {
      material = NodeMaterial.Parse(nodeMaterial, scene, '');
    } catch (e) {
      onError?.(`已有 NodeMaterial 解析失败，已回退默认材质：${e.message}`);
    }
  }
  if (!material) {
    material = NodeMaterial.CreateDefault(`studio-nme-${Date.now().toString(36)}`, scene);
  }
  material.name = `studio-nme-${Date.now().toString(36)}`;
  hostElement.replaceChildren();
  let lastSavedAt = 0;
  NodeEditor.Show({
    nodeMaterial: material,
    hostElement,
    customSave: {
      label: '保存到场景',
      action: async (data) => {
        lastSavedAt = Date.now();
        await onSave?.(data, material);
      },
    },
  });
  let disposed = false;
  return {
    material,
    // 不依赖编辑器内部“保存”按钮：宿主可用当前内存中的材质直接序列化
    serialize: () => JSON.stringify(material.serialize()),
    lastSavedAt: () => lastSavedAt,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      hostElement.replaceChildren();
      try { material.dispose(true, true); } catch { /* 已释放 */ }
    },
  };
}

export async function openNodeParticleEditor({ scene, nodeParticleSystemSet = null, hostElement, onSave, onError }) {
  const [{ NodeParticleEditor }, { NodeParticleSystemSet }] = await Promise.all([
    import('@babylonjs/node-particle-editor'),
    // 全量注册官方粒子块：确保 Parse / 预览 / buildAsync 都能找到序列化里的块
    import('@babylonjs/core/Particles/Node/index.js'),
  ]);
  let set = null;
  if (nodeParticleSystemSet && typeof nodeParticleSystemSet === 'object') {
    try {
      set = NodeParticleSystemSet.Parse(nodeParticleSystemSet);
    } catch (e) {
      onError?.(`已有 NodeParticleSystemSet 解析失败，已回退默认粒子：${e.message}`);
    }
  }
  if (!set) {
    set = NodeParticleSystemSet.CreateDefault(`studio-npe-${Date.now().toString(36)}`);
  }
  // Babylon 9.39 的 setToDefault 只写 _systemBlocks；补登记 attachedBlocks，序列化/编辑器加载才完整
  for (const system of set.systemBlocks || []) set._initializeBlock?.(system);
  hostElement.replaceChildren();
  let lastSavedAt = 0;
  NodeParticleEditor.Show({
    nodeParticleSet: set,
    hostScene: scene,
    hostElement,
    // 宿主自己持有 set 并序列化，编辑器关闭时不要释放
    disposeOnClose: false,
    customSave: {
      label: '保存到场景',
      action: async (data) => {
        lastSavedAt = Date.now();
        await onSave?.(data, set);
      },
    },
  });
  let disposed = false;
  return {
    set,
    // 不依赖编辑器内部“保存”按钮：宿主可用当前内存中的 set 直接序列化
    serialize: () => {
      for (const system of set.systemBlocks || []) set._initializeBlock?.(system);
      return JSON.stringify(set.serialize());
    },
    lastSavedAt: () => lastSavedAt,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      hostElement.replaceChildren();
      try { set.dispose(); } catch { /* 已释放 */ }
    },
  };
}
