FROM nginx:1.27-alpine

# nginx must be able to run unprivileged, so move everything off port 80
# and into paths a non-root user can write.
RUN rm -rf /usr/share/nginx/html/* /etc/nginx/conf.d/default.conf

COPY nginx.conf /etc/nginx/conf.d/game.conf
COPY index.html /usr/share/nginx/html/
COPY css/ /usr/share/nginx/html/css/
COPY js/  /usr/share/nginx/html/js/

# The pid file and cache dirs default to root-owned paths, so point them
# somewhere the nginx user can actually write before dropping privileges.
RUN sed -i -E 's|^pid\s+.*;|pid /tmp/nginx.pid;|' /etc/nginx/nginx.conf \
 && chown -R nginx:nginx /usr/share/nginx/html /var/cache/nginx \
 && chmod -R a+rX /usr/share/nginx/html \
 && grep -q 'pid /tmp/nginx.pid;' /etc/nginx/nginx.conf

USER nginx
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s \
  CMD wget -qO- http://127.0.0.1:8080/health || exit 1

CMD ["nginx", "-g", "daemon off;"]
