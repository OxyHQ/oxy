# Asset worker activity

The standalone asset-variant consumer publishes as `oxy-asset-variant-worker` only when the dedicated `OXY_ACTIVITY_API_KEY` / `OXY_ACTIVITY_API_SECRET` credential pair is present, and requires a valid `AWS_REGION` once it is. There is no separate enablement flag: this credential is used for nothing else, so its presence alone is the gate. Missing or blank credentials stay off even when AWS storage credentials exist. The worker heartbeat becomes ready after PostgreSQL is reachable and the consumer has started, and becomes unready before shutdown drains the consumer and stops publication.

Each consumed job records an internal inbound media operation. The source region is the worker's own: the API that wrote the request and the worker that claims it run in one region. The public aggregate contains no file ID, job ID, user ID, URL or payload. Failed rendition attempts remain observable operations and are retried from the queue table. The observer does not invent a completed response or a return queue job.

The shared publisher also observes real outgoing fetch and Node HTTP operations, including media storage requests. Remote geography is shown only when observed and trusted; a storage hostname alone does not locate an external endpoint. Native image transformations are not network hops and generate no synthetic map lines.
