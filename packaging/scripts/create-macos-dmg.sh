#!/usr/bin/env bash
# 由已构建的 .app 直接生成压缩 DMG，避免 Tauri bundle_dmg.sh 挂载/卸载临时读写镜像时在 CI 上触发 hdiutil EBUSY。
set -euo pipefail

APP_PATH="${1:?用法: create-macos-dmg.sh <app-path> <output-dmg> [volume-name]}"
OUTPUT_DMG="${2:?用法: create-macos-dmg.sh <app-path> <output-dmg> [volume-name]}"
VOLUME_NAME="${3:-易道卷宗}"

STAGING_DIR="$(mktemp -d "${RUNNER_TEMP:-/tmp}/macos-dmg.XXXXXX")"
trap 'rm -rf "$STAGING_DIR"' EXIT

# 禁止挂载后的 DMG 卷被 Spotlight 索引
touch "$STAGING_DIR/.metadata_never_index"
ditto "$APP_PATH" "$STAGING_DIR/$(basename "$APP_PATH")"
ln -s /Applications "$STAGING_DIR/Applications"
sync
mkdir -p "$(dirname "$OUTPUT_DMG")"

for attempt in 1 2 3 4 5; do
  if hdiutil create -volname "$VOLUME_NAME" -srcfolder "$STAGING_DIR" -fs HFS+ -format UDZO -ov "$OUTPUT_DMG"; then
    exit 0
  fi
  if [[ "$attempt" -eq 5 ]]; then
    break
  fi
  echo "hdiutil create 第 ${attempt} 次失败，$((attempt * 5)) 秒后重试" >&2
  sleep $((attempt * 5))
done

echo "DMG 创建失败：$OUTPUT_DMG" >&2
exit 1
