# tb-gateway 3.7.2 镜像内置 asyncua 2.2.0，但该版本 OPC UA connector 仍按 asyncua 1.x API
# 编写（protocol.state 字符串比较、_closing、_watchdog_intervall、set_security 等），
# 导致连接成功却被判定失败、每 ~120s 重连一次。此处仅把 asyncua 固定回 1.x 修复链路。
FROM thingsboard/tb-gateway:3.7.2
RUN pip install --no-cache-dir asyncua==1.1.5
