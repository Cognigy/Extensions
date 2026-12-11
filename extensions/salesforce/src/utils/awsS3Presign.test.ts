import * as assert from "node:assert";
import { describe, it } from "node:test";
import { extractS3KeyFromCognigyUrl, generatePresignedGetUrl, uriEncode } from "./awsS3Presign";

describe("uriEncode", () => {
    it("encodes everything except RFC 3986 unreserved characters", () => {
        assert.strictEqual(uriEncode("report(1)!'*.pdf"), "report%281%29%21%27%2A.pdf");
        assert.strictEqual(uriEncode("a b~c-d_e.f"), "a%20b~c-d_e.f");
        assert.strictEqual(uriEncode("Bericht über.pdf"), "Bericht%20%C3%BCber.pdf");
    });
});

describe("extractS3KeyFromCognigyUrl", () => {
    it("takes the decoded last path segment, without query or fragment", () => {
        assert.strictEqual(extractS3KeyFromCognigyUrl("https://files-api-trial.cognigy.cloud/v1.0/org/proj/abc123-file%20name.pdf?token=x#y"), "abc123-file name.pdf");
        assert.strictEqual(extractS3KeyFromCognigyUrl("https://files-api-trial.cognigy.cloud/v1.0/org/proj/key.png/"), "key.png");
    });

    it("refuses keys that decode to a path", () => {
        assert.throws(() => extractS3KeyFromCognigyUrl("https://files-api-trial.cognigy.cloud/v1.0/org/proj/private%2Freport.pdf"), /not a single file name/);
        assert.throws(() => extractS3KeyFromCognigyUrl("https://files-api-trial.cognigy.cloud/v1.0/org/proj/..%5Csecret.pdf"), /not a single file name/);
    });

    it("rejects a URL without a file name", () => {
        assert.throws(() => extractS3KeyFromCognigyUrl("https://files-api-trial.cognigy.cloud/"), /No file name/);
    });
});

describe("generatePresignedGetUrl", () => {
    it("signs the encoded key once (no double encoding)", () => {
        const url = generatePresignedGetUrl({ accessKeyId: "AKIDEXAMPLE", secretAccessKey: "secret", region: "eu-central-1", bucket: "bucket", objectKey: "file name(1).pdf" });
        assert.ok(url.startsWith("https://bucket.s3.eu-central-1.amazonaws.com/file%20name%281%29.pdf?"));
        assert.ok(/X-Amz-Signature=[0-9a-f]{64}$/.test(url));
        assert.ok(!url.includes("%2520"));
    });
});
