#!/bin/bash
# 全量回归：逐套件串行执行，单套件 20 分钟超时；结果汇总到 logs/regression/summary.txt
# 目录按脚本自身位置推导（兼容 Windows Git Bash 与 Linux CI）
cd "$(dirname "$0")/../.." || exit 1
ROOT="$(pwd)"
OUT=logs/regression
mkdir -p "$OUT"
SUM="$OUT/summary.txt"
: > "$SUM"
# M3：回归期间各套件保存测试场景会经 /api/scene 钩子产生治理版本快照；开头备份、结尾恢复，避免污染用户版本历史
GOV_VER_DIR=data/governance/versions
GOV_VER_BACKUP="$OUT/.versions-backup"
if [ -d "$GOV_VER_DIR" ]; then rm -rf "$GOV_VER_BACKUP"; cp -r "$GOV_VER_DIR" "$GOV_VER_BACKUP"; fi

run() {
  local name="$1"; shift
  local start=$(date +%s)
  echo "== $name ==" | tee -a "$SUM"
  if timeout 1200 "$@" > "$OUT/$name.log" 2>&1; then
    echo "PASS  $name  ($(( $(date +%s) - start ))s)" | tee -a "$SUM"
  else
    local code=$?
    local why="exit=$code"
    [ "$code" = "124" ] && why="timeout(1200s)"
    echo "FAIL  $name  ($why, $(( $(date +%s) - start ))s)" | tee -a "$SUM"
  fi
}

run validate-scene      npm run validate:scene
run verify-auth         node tools/verify/verify-auth.mjs
run verify-mcp          npm run verify:mcp
run verify-runtime      node tools/verify/verify-runtime.mjs
run verify-studio       node tools/verify/verify-studio.mjs
run verify-studio-2d    node tools/verify/verify-studio-2d.mjs
run verify-studio-3d    node tools/verify/verify-studio-3d.mjs
run verify-script       node tools/verify/verify-script.mjs
run verify-linkage      node tools/verify/verify-linkage.mjs
run verify-twin         node tools/verify/verify-twin.mjs
run verify-twin-kinematics node tools/verify/verify-twin-kinematics.mjs
run verify-ai           node tools/verify/verify-ai.mjs
run verify-animation    node tools/verify/verify-animation.mjs
run verify-render       node tools/verify/verify-render.mjs
run verify-render-ext   node tools/verify/verify-render-ext.mjs
run verify-effects      node tools/verify/verify-effects.mjs
run verify-fx-gizmo     node tools/verify/verify-fx-gizmo.mjs
run verify-dock         node tools/verify/verify-dock.mjs
run verify-orchestration node tools/verify/verify-orchestration.mjs
run verify-orch-flow    node tools/verify/verify-orch-flow.mjs
run verify-prefab       node tools/verify/verify-prefab.mjs
run verify-studio-unified node tools/verify/verify-studio-unified.mjs
run verify-studio-materials node tools/verify/verify-studio-materials.mjs
run verify-shader     node tools/verify/verify-shader.mjs
run verify-shader-ext node tools/verify/verify-shader-ext.mjs
run verify-release      node tools/verify/verify-release.mjs
run verify-unity        node tools/verify/verify-unity.mjs
run verify-gateway      node tools/verify/verify-gateway.mjs
run verify-model-formats node tools/verify/verify-model-formats.mjs
run verify-governance   node tools/verify/verify-governance.mjs
run verify-analysis     node tools/verify/verify-analysis.mjs
run verify-simulation   node tools/verify/verify-simulation.mjs
run verify-simulation-models node tools/verify/verify-simulation-models.mjs
run verify-ha         node tools/verify/verify-ha.mjs
run viewer-build        npm --prefix viewer run build
run studio-build        npm --prefix studio run build

# 恢复治理版本目录（仅当开头成功备份过）
if [ -d "$GOV_VER_BACKUP" ]; then
  rm -rf "$GOV_VER_DIR" && cp -r "$GOV_VER_BACKUP" "$GOV_VER_DIR" && rm -rf "$GOV_VER_BACKUP"
fi

echo "== DONE ==" | tee -a "$SUM"
