FROM node:24-bookworm-slim@sha256:01d566e8d94d8c619591d78652babfccd3c6992a3dffa9ed5ab39e11cf6c70e9 AS build
ARG APP_NAME
WORKDIR /app
RUN npm install --global pnpm@10.34.9
COPY . .
RUN pnpm install --frozen-lockfile --ignore-scripts
RUN pnpm --filter ${APP_NAME} build

FROM nginx:1.28-alpine@sha256:a8b39bd9cf0f83869a2162827a0caf6137ddf759d50a171451b335cecc87d236
ARG APP_NAME
COPY infra/nginx.conf /etc/nginx/nginx.conf
RUN if [ "$APP_NAME" = "chat" ]; then \
      printf '%s\n' 'client_max_body_size 21m;' 'location ^~ /api/v1/admin { return 404; }' > /etc/nginx/eap-extra-locations.conf; \
    else \
      printf '%s\n' 'client_max_body_size 21m;' > /etc/nginx/eap-extra-locations.conf; \
    fi
COPY --from=build /app/apps/${APP_NAME}/dist /usr/share/nginx/html
USER nginx
EXPOSE 8080
ENTRYPOINT ["nginx"]
CMD ["-g", "daemon off;"]
