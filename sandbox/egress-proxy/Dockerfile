# Egress proxy for sandboxes: package registries only. See squid.conf.
FROM alpine:3.21
RUN apk add --no-cache squid
COPY squid.conf /etc/squid/squid.conf
EXPOSE 3128
USER squid
CMD ["squid", "-N", "-d", "1", "-f", "/etc/squid/squid.conf"]
