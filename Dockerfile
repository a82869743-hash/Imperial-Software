# Imperial ERP: small production image. Data (database, uploads, backups) lives in the /data volume.
FROM node:22-slim
ENV NODE_ENV=production PORT=3000 DATA_DIR=/data
WORKDIR /app
COPY package.json package-lock.json ./
# Fail the build if the install did not really work (npm can exit 0 after a crash).
RUN npm ci --omit=dev && node -e "['express','better-sqlite3','web-push','pdfkit','baileys-antiban','imapflow','nodemailer','mailparser'].forEach(m => require(m)); Promise.all([import('@whiskeysockets/baileys'), import('pdfjs-dist/legacy/build/pdf.mjs')]).catch(e => { console.error(e); process.exit(1); })" && npm cache clean --force
COPY server.js messaging.js messages.js mailconnect.js mail.js tally.js leadsync.js attendance.js docs.js learning.js ai.js wagateway.js wabot.js campaigns.js approvals.js agents.js factory.js sales.js people-agents.js drafts.js todos.js interns.js more-agents.js ops-agents.js people-owner.js round7.js ./
COPY public ./public
RUN mkdir -p /data && chown -R node:node /data
USER node
VOLUME /data
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server.js"]
