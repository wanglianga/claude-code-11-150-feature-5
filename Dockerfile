# syntax=docker/dockerfile:1

# ---- 构建阶段：安装依赖并产出静态资源 ----
FROM node:22-alpine AS build
WORKDIR /app

# 国内镜像源（如构建环境可直连 npm 官方源，可覆盖 --build-arg NPM_REGISTRY）
ARG NPM_REGISTRY=https://registry.npmmirror.com
RUN npm config set registry ${NPM_REGISTRY}

COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY . .
RUN npm run build

# ---- 运行阶段：nginx 托管纯静态产物 ----
FROM nginx:1.27-alpine AS runtime
COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1/ >/dev/null 2>&1 || exit 1
CMD ["nginx", "-g", "daemon off;"]
