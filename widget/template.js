// ThingsBoard 自定义 Widget 壳（latest 类型）——只负责 iframe 尺寸与数据转发，不包含场景逻辑。
// Runtime（viewer/ 独立 SPA）消费 scene.json、构建 Babylon 场景并渲染。
// 数据协议 v1：{ protocol: 1, type: 'tb-telemetry', ts, entities: { '<数据源名称>': { key: value } } }
// 宿主握手：Runtime → { type: 'twin-ready' }；Widget 收到后立即补发最后一份数据。
const TWIN_PROTOCOL = 1;
self.typeParameters = function () {
  return {
    maxDatasources: 16,
    maxDataKeys: 128,
    dataKeysOptional: true,
    singleEntity: false,
  };
};

self.onInit = function () {
  self.frame = null;
  self.lastEntities = null;
  self.lastTs = 0;
  self.ready = false;

  self.findFrame = function () {
    try {
      if (self.ctx.$container && self.ctx.$container.length) {
        var el = self.ctx.$container[0];
        return el.querySelector ? el.querySelector('#dt-twin-frame') : null;
      }
    } catch (e) { /* ignore */ }
    return document.getElementById('dt-twin-frame');
  };

  self.frame = self.findFrame();

  self.send = function (payload) {
    if (!self.frame || !self.frame.contentWindow) return;
    try {
      self.frame.contentWindow.postMessage(payload, '*');
    } catch (e) {
      console.warn('[dt-twin] postMessage 失败', e);
    }
  };

  self.flush = function () {
    if (self.lastEntities) {
      self.send({ protocol: TWIN_PROTOCOL, type: 'tb-telemetry', ts: self.lastTs, entities: self.lastEntities });
    }
  };

  window.addEventListener('message', function (ev) {
    var d = ev.data;
    if (d && d.type === 'twin-ready') {
      self.ready = true;
      self.flush();
      hideOverlay();
    }
  });

  if (self.frame) {
    // 场景地址可在 Widget「设置 → 高级」的 settings JSON 里用 sceneUrl 覆盖
    try {
      if (self.ctx.settings && self.ctx.settings.sceneUrl) {
        self.frame.src = self.ctx.settings.sceneUrl;
      }
    } catch (e) { /* ignore */ }
    self.frame.addEventListener('load', function () { self.flush(); });
  }

  // iframe 可能随时重载，周期性重发最后一份数据
  self.resendTimer = setInterval(self.flush, 3000);

  // 15 秒仍无数据则给出提示
  self.overlayTimer = setTimeout(function () {
    if (!self.ready && !self.lastEntities) {
      showOverlay('3D 场景未就绪：请确认 http://localhost:5180 可访问（scripts/services.ps1 start）');
    } else if (!self.lastEntities) {
      showOverlay('尚无遥测数据：请检查本 Widget 的数据源（devices.json / 模拟器是否运行）');
    }
  }, 15000);
};

function overlayEl() {
  try {
    if (self.ctx && self.ctx.$container && self.ctx.$container.length) {
      return self.ctx.$container[0].querySelector('#dt-twin-overlay');
    }
  } catch (e) { /* ignore */ }
  return document.getElementById('dt-twin-overlay');
}
function showOverlay(text) {
  var el = overlayEl();
  if (el) { el.textContent = text; el.style.display = 'block'; }
}
function hideOverlay() {
  var el = overlayEl();
  if (el) el.style.display = 'none';
}

self.onDataUpdated = function () {
  try {
    var sub = self.ctx.defaultSubscription;
    if (!sub || !sub.data) return;
    var entities = {};
    var count = 0;
    sub.data.forEach(function (item) {
      if (!item || !item.data || !item.data.length) return;
      var entName = null;
      if (item.datasource) {
        entName = item.datasource.entityName || item.datasource.name || null;
      }
      var keyName = null;
      if (item.dataKey && item.dataKey.name) keyName = item.dataKey.name;
      else if (item.name) keyName = item.name;
      if (!entName || !keyName) return;
      var last = item.data[item.data.length - 1];
      if (!last) return;
      if (!entities[entName]) entities[entName] = {};
      entities[entName][keyName] = last[1];
      count++;
    });
    if (!count) return;
    self.lastEntities = entities;
    self.lastTs = Date.now();
    self.send({ protocol: TWIN_PROTOCOL, type: 'tb-telemetry', ts: self.lastTs, entities: entities });
    hideOverlay();
  } catch (e) {
    console.error('[dt-twin] onDataUpdated 处理失败', e);
  }
};

self.onDestroy = function () {
  if (self.resendTimer) clearInterval(self.resendTimer);
  if (self.overlayTimer) clearTimeout(self.overlayTimer);
};
