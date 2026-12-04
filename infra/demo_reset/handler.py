"""Nightly wipe of the public demo account: its conversation transcripts and long-term memories."""
import os

import boto3

s3 = boto3.client("s3")
memory = boto3.client("bedrock-agentcore")


def handler(event, context):
    bucket, sub, memory_id = os.environ["BUCKET"], os.environ["DEMO_SUB"], os.environ["MEMORY_ID"]

    transcripts = 0
    for page in s3.get_paginator("list_objects_v2").paginate(Bucket=bucket, Prefix=f"users/{sub}/sessions/"):
        for obj in page.get("Contents", []):
            s3.delete_object(Bucket=bucket, Key=obj["Key"])
            transcripts += 1

    records = 0
    for namespace in (f"/users/{sub}/preferences/", f"/users/{sub}/facts/"):
        kwargs = {"memoryId": memory_id, "namespace": namespace, "maxResults": 100}
        while True:
            response = memory.list_memory_records(**kwargs)
            for record in response.get("memoryRecordSummaries", []):
                memory.delete_memory_record(memoryId=memory_id, memoryRecordId=record["memoryRecordId"])
                records += 1
            if not response.get("nextToken"):
                break
            kwargs["nextToken"] = response["nextToken"]

    result = {"transcripts_deleted": transcripts, "memory_records_deleted": records}
    print(result)
    return result
