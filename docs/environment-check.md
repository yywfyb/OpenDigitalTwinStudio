# 环境检查记录

检查时间：2026-12-11（Asia/Shanghai）

| 项目 | 结果 | 说明 |
| --- | --- | --- |
| Docker Desktop | 已安装，客户端 v29.6.1；检查时引擎未运行，已自动启动（约 20s 就绪） | Docker Compose v5.1.4 |
| Docker 引擎 | linux，32 CPU，VM 内存约 3.8 GB | Windows 10.0.26300（x64） |
| WSL2 | 正常：Ubuntu-22.04、docker-desktop 发行版均为 WSL 2 | 无升级动作 |
| Node.js / npm | v24.11.1 / 11.6.2 | npm registry: npmmirror.com（国内镜像） |
| 物理内存 | 63.8 GB | 远超建议的 8 GB |
| 磁盘可用 | C: 26.9 GB / D: 37.8 GB | 项目放 D:\digital-twin-mvp |
| Docker Hub 直连 | 不通（registry-1.docker.io 超时） | 国内网络环境 |
| Docker 镜像加速 | Docker Desktop 已配置镜像源：docker.1ms.run / docker.m.daocloud.io / docker.xuanyuan.me / registry.cn-hangzhou.aliyuncs.com（均返回 401 = 可达） | 拉镜像走镜像源 |
| 端口占用检查 | 8080 / 1883 / 8883 / 7070 / 5683-5688 / 5173 / 5180 均空闲 | 无冲突 |
| ThingsBoard 版本 | 最新 release v4.4.2（官方部署形态：tb-node + postgres:18） | 见 docker-compose.yml |
| GitHub 直连 | api.github.com / raw.githubusercontent.com 可用（raw 偶发慢） | 用于获取官方文档与参考数据 |
