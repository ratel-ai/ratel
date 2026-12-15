# The image runs one bundled file: `pnpm sandbox:project-agent:build` (in web/) writes
# dist/eval.mjs first. @ratel-ai/sdk stays out of the bundle: it loads a native addon.
FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production
RUN npm install --omit=dev --no-audit --no-fund @ratel-ai/sdk@0.17.0
COPY dist/eval.mjs ./eval.mjs
USER node
EXPOSE 8080
CMD ["node", "eval.mjs"]
