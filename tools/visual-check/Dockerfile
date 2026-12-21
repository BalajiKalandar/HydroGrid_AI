# Official Playwright image (Chromium and system libraries included), pinned to the npm package version.
FROM mcr.microsoft.com/playwright:v1.49.1-noble
WORKDIR /check
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY proxy.mjs check.mjs ./
CMD ["node", "check.mjs"]
