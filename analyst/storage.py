import json
from functools import cache
from pathlib import PurePosixPath

import boto3
from botocore.config import Config


@cache
def s3_client(region: str):
    # Presigned URLs must use the regional hostname: the default global one (s3.amazonaws.com)
    # resolves to us-east-1, which the sandbox's ap-south-1 S3 gateway endpoint can't reach.
    return boto3.client("s3", region_name=region, endpoint_url=f"https://s3.{region}.amazonaws.com",
                        config=Config(signature_version="s3v4", s3={"addressing_style": "virtual"}))


def dataset_prefix(user_id: str) -> str:
    return f"users/{user_id}/datasets/"


def list_dataset_objects(region: str, bucket: str, user_id: str) -> dict[str, tuple[str, str]]:
    """Map each of the user's dataset file names to (S3 key, ETag); the ETag changes when a file is re-uploaded."""
    pages = s3_client(region).get_paginator("list_objects_v2").paginate(Bucket=bucket, Prefix=dataset_prefix(user_id))
    return {PurePosixPath(obj["Key"]).name: (obj["Key"], obj["ETag"])
            for page in pages for obj in page.get("Contents", []) if not obj["Key"].endswith("/")}


def list_datasets(region: str, bucket: str, user_id: str) -> dict[str, str]:
    """Map each of the user's dataset file names to its S3 key."""
    return {name: key for name, (key, _) in list_dataset_objects(region, bucket, user_id).items()}


def get_json(region: str, bucket: str, key: str) -> dict | None:
    try:
        body = s3_client(region).get_object(Bucket=bucket, Key=key)["Body"].read()
    except s3_client(region).exceptions.NoSuchKey:
        return None
    return json.loads(body)


def put_json(region: str, bucket: str, key: str, value: dict) -> None:
    s3_client(region).put_object(Bucket=bucket, Key=key, Body=json.dumps(value, separators=(",", ":")).encode(),
                                 ContentType="application/json")


def presigned_get(region: str, bucket: str, key: str, expires_seconds: int = 300) -> str:
    return s3_client(region).generate_presigned_url("get_object", Params={"Bucket": bucket, "Key": key},
                                                    ExpiresIn=expires_seconds)
