import * as crypto from "crypto";

interface IPresignOptions {
    accessKeyId: string;
    secretAccessKey: string;
    region: string;
    bucket: string;
    objectKey: string;
    expiresInSeconds?: number;
}

/**
 * AWS SigV4 UriEncode: encode every byte except A-Z a-z 0-9 - . _ ~ (RFC 3986 unreserved).
 * encodeURIComponent leaves ! ' ( ) * unencoded, which S3 would reject as a signature mismatch.
 */
export function uriEncode(value: string): string {
    return encodeURIComponent(value).replace(/[!'()*]/g, (c: string) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

function hmac(key: Buffer | string, data: string): Buffer {
    return crypto.createHmac("sha256", key).update(data, "utf8").digest();
}

function sha256Hex(data: string): string {
    return crypto.createHash("sha256").update(data, "utf8").digest("hex");
}

function getSigningKey(secretKey: string, dateStamp: string, region: string): Buffer {
    const kDate = hmac("AWS4" + secretKey, dateStamp);
    const kRegion = hmac(kDate, region);
    const kService = hmac(kRegion, "s3");
    return hmac(kService, "aws4_request");
}

/**
 * Generates a presigned GET URL for an S3 object using AWS Signature V4.
 * Allows the extension to fetch private S3 objects without making them public.
 */
export function generatePresignedGetUrl(options: IPresignOptions): string {
    const { accessKeyId, secretAccessKey, region, bucket, objectKey, expiresInSeconds = 300 } = options;

    const now = new Date();
    const dateTime = now.toISOString().replace(/[:\-]|\.\d{3}/g, "").slice(0, 15) + "Z";
    const dateStamp = dateTime.slice(0, 8);

    const host = `${bucket}.s3.${region}.amazonaws.com`;
    const credentialScope = `${dateStamp}/${region}/s3/aws4_request`;
    const credential = `${accessKeyId}/${credentialScope}`;

    const queryParams: Record<string, string> = {
        "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
        "X-Amz-Credential": credential,
        "X-Amz-Date": dateTime,
        "X-Amz-Expires": String(expiresInSeconds),
        "X-Amz-SignedHeaders": "host",
    };

    const canonicalQueryString = Object.keys(queryParams)
        .sort()
        .map(k => `${uriEncode(k)}=${uriEncode(queryParams[k])}`)
        .join("&");

    const encodedKey = objectKey.split("/").map(uriEncode).join("/");

    const canonicalHeaders = `host:${host}\n`;
    const canonicalRequest = [
        "GET",
        `/${encodedKey}`,
        canonicalQueryString,
        canonicalHeaders,
        "host",
        "UNSIGNED-PAYLOAD"
    ].join("\n");

    const stringToSign = [
        "AWS4-HMAC-SHA256",
        dateTime,
        credentialScope,
        sha256Hex(canonicalRequest)
    ].join("\n");

    const signingKey = getSigningKey(secretAccessKey, dateStamp, region);
    const signature = hmac(signingKey, stringToSign).toString("hex");

    return `https://${host}/${encodedKey}?${canonicalQueryString}&X-Amz-Signature=${signature}`;
}

/**
 * Extracts the S3 object key from a Cognigy files-api URL.
 * e.g. https://files-api-*.cognigy.cloud/v1.0/{orgId}/{projectId}/{objectKey}?token=x
 * gives objectKey: the last path segment, without query or fragment, percent-decoded
 * (it is encoded again when the request is signed).
 */
export function extractS3KeyFromCognigyUrl(url: string): string {
    const segments = new URL(url).pathname.split("/").filter(Boolean);
    const last = segments[segments.length - 1];
    if (!last) throw new Error(`No file name found in "${url}"`);
    const key = decodeURIComponent(last);
    // Uploaded files are single keys. A decoded "/", "\" or ".." would let a crafted URL
    // reach other objects in the bucket, so it is refused.
    if (/[\/\\]/.test(key) || key.includes("..")) {
        throw new Error(`The file key in "${url}" is not a single file name`);
    }
    return key;
}
