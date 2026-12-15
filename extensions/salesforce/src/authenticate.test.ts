import * as assert from "node:assert";
import { afterEach, describe, it, mock } from "node:test";
import axios from "axios";
import { authenticate, describeAuthenticationError } from "./authenticate";

const connection = {
    consumerKey: "KEY123",
    consumerSecret: "SECRET456",
    instanceUrl: "https://acme.my.salesforce.com"
};

describe("authenticate", () => {
    afterEach(() => mock.restoreAll());

    it("reports Salesforce's own error and description when the token request fails", async () => {
        mock.method(axios, "post", async () => {
            throw Object.assign(new Error("Request failed with status code 400"), {
                response: { status: 400, data: { error: "invalid_client_id", error_description: "client identifier invalid" } }
            });
        });
        await assert.rejects(authenticate(connection), (error: Error) => {
            assert.match(error.message, /HTTP 400/);
            assert.match(error.message, /invalid_client_id: client identifier invalid/);
            assert.match(error.message, /acme\.my\.salesforce\.com\/services\/oauth2\/token/);
            assert.match(error.message, /Client Credentials Flow/);
            assert.doesNotMatch(error.message, /KEY123|SECRET456/);
            return true;
        });
    });

    it("keeps a short, readable message when the answer is HTML or there is no response", () => {
        const html = describeAuthenticationError(
            { response: { status: 404, data: "<html>\n  <body>Not   found</body>\n</html>" } },
            "https://x.my.salesforce.com"
        );
        assert.match(html, /HTTP 404/);
        assert.match(html, /<html> <body>Not found<\/body> <\/html>/);
        const none = describeAuthenticationError({ code: "ENOTFOUND", message: "getaddrinfo ENOTFOUND x" }, "https://x.my.salesforce.com");
        assert.match(none, /ENOTFOUND/);
        assert.match(none, /getaddrinfo ENOTFOUND x/);
    });

    it("still returns a client when authentication succeeds", async () => {
        mock.method(axios, "post", async () => ({ data: { access_token: "tok" } }));
        const client = await authenticate(connection);
        assert.strictEqual(client.accessToken, "tok");
    });
});
