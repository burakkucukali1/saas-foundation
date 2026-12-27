---
'@workspace/scripts': minor
'@workspace/testing': minor
'@workspace/telemetry': minor
---

An optional export of traces, logs and metrics from the local OpenTelemetry Collector to Grafana
Cloud over OTLP, on only when `GRAFANA_CLOUD_OTLP_ENDPOINT`, `GRAFANA_CLOUD_INSTANCE_ID` and
`GRAFANA_CLOUD_API_TOKEN` are set; the local Tempo, Loki, Prometheus and Grafana are unchanged.
`pnpm infra:*` adds the export's Compose file only then and stops on a partial setting.
`@workspace/testing` exports `readComposeService`, `findRepositoryRoot` and `pinRyukImage`, and the
telemetry package gains an integration test of the export against the pinned collector image.
