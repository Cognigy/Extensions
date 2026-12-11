import { createNodeDescriptor, INodeFunctionBaseParams } from "@cognigy/extension-tools";
import { authenticate } from "../authenticate";

export interface ISearchContactParams extends INodeFunctionBaseParams {
    config: {
        oauthConnection: {
            consumerKey: string;
            consumerSecret: string;
            instanceUrl: string;
        };
        contactField: string;
        contactFieldValue: string;
        storeLocation: string;
        contextKey: string;
        inputKey: string;
    };
}

interface ISalesforceContactField {
    name: string;                // API Name of the field (e.g., "FirstName")
    label: string;               // Display label for the field (e.g., "First Name")
    type: string;
    length?: number;
    nillable: boolean;
    custom: boolean;
    defaultedOnCreate: boolean;
    sortable: boolean;
    unique: boolean;
    updateable: boolean;
    calculated: boolean;
    creatable: boolean;
    deprecatedAndHidden: boolean;
}


export const searchContactNode = createNodeDescriptor({
    type: "searchContact",
    defaultLabel: "Search Contact",
    summary: "Find Salesforce Contacts by any field value",
    fields: [
        {
            key: "oauthConnection",
            label: {
                deDE: "Salesforce Connected App",
                default: "Salesforce Connected App",
            },
            type: "connection",
            params: {
                connectionType: "oauth",
                required: true
            }
        },
        {
            key: "contactField",
            type: "select",
            label: {
                deDE: "Feld",
                default: "Field"
            },
            description: {
                deDE: "Welches Feld zur Kontaktsuche verwendet werden soll",
                default: "Which field should be used for searching for the contact"
            },
            defaultValue: "Phone",
            params: {
                required: true,
            },
            optionsResolver: {
                dependencies: ["oauthConnection"],
                resolverFunction: async ({ api, config }) => {
                    try {
                        const { consumerKey, consumerSecret, instanceUrl: rawInstanceUrl }: ISearchContactParams["config"]["oauthConnection"] = config.oauthConnection;
                        // Resolvers run in isolation, so the URL is normalised here the same way as in authenticate()
                        let instanceUrl = String(rawInstanceUrl ?? "").trim();
                        if (!/^https?:\/\//i.test(instanceUrl)) instanceUrl = `https://${instanceUrl}`;
                        try {
                            const host = new URL(instanceUrl).hostname.toLowerCase()
                                .replace(/\.my\.salesforce-setup\.com$/, ".my.salesforce.com")
                                .replace(/\.sandbox\.lightning\.force\.com$/, ".sandbox.my.salesforce.com")
                                .replace(/\.develop\.lightning\.force\.com$/, ".develop.my.salesforce.com")
                                .replace(/\.lightning\.force\.com$/, ".my.salesforce.com");
                            instanceUrl = `https://${host}`;
                        } catch {
                            // Keep it as entered: the token request then reports the problem
                        }

                        // Step 1: Authenticate with Salesforce using OAuth2
                        const data = `grant_type=client_credentials&client_id=${encodeURIComponent(consumerKey)}&client_secret=${encodeURIComponent(consumerSecret)}`;

                        const authResponse = await api.httpRequest({
                            method: "POST",
                            url: `${instanceUrl}/services/oauth2/token`,
                            headers: {
                                "Content-Type": "application/x-www-form-urlencoded",
                            },
                            // @ts-ignore
                            data: data,
                        });

                        // Step 2: Retrieve the metadata for the "Contact" object
                        const describeResponse = await api.httpRequest({
                            method: "GET",
                            url: `${instanceUrl}/services/data/v56.0/sobjects/Contact/describe`,
                            headers: {
                                Authorization: `Bearer ${authResponse?.data?.access_token}`,
                            },
                        });

                        // Step 3: Map the fields to an array with label and name
                        return describeResponse?.data?.fields.map((field: ISalesforceContactField) => ({
                            label: field.label,
                            value: field.name,
                        }));

                    } catch (error) {
                        const errorMessage = error instanceof Error
                            ? error.message
                            : JSON.stringify(error);
                        throw new Error(`Error retrieving Contact fields: ${errorMessage}`);
                    }
                },
            }
        },
        {
            key: "contactFieldValue",
            type: "cognigyText",
            label: {
                deDE: "Wert",
                default: "Value"
            },
            description: {
                deDE: "Der Wert des ausgewählten Kontaktfeldes",
                default: "The actual value for the selected Contact field"
            },
            defaultValue: "{{input.userId}}",
            params: {
                required: true
            },
        },
        {
            key: "storeLocation",
            type: "select",
            label: {
                deDE: "Ergebnisspeicherung",
                default: "Where to store the result"
            },
            defaultValue: "input",
            params: {
                options: [
                    {
                        label: "Input",
                        value: "input"
                    },
                    {
                        label: "Context",
                        value: "context"
                    }
                ],
                required: true
            },
        },
        {
            key: "inputKey",
            type: "text",
            label: {
                deDE: "Input Schlüssel für Ergebnisspeicherung",
                default: "Input Key to store Result"
            },
            defaultValue: "salesforce.contact",
            condition: {
                key: "storeLocation",
                value: "input"
            }
        },
        {
            key: "contextKey",
            type: "text",
            label: {
                deDE: "Context Schlüssel für Ergebnisspeicherung",
                default: "Context Key to store Result"
            },
            defaultValue: "salesforce.contact",
            condition: {
                key: "storeLocation",
                value: "context"
            }
        },
    ],
    sections: [
        {
            key: "storage",
            label: {
                deDE: "Ergebnisspeicherung",
                default: "Storage Option"
            },
            defaultCollapsed: true,
            fields: [
                "storeLocation",
                "inputKey",
                "contextKey",
            ]
        }
    ],
    form: [
        { type: "field", key: "oauthConnection" },
        { type: "field", key: "contactField" },
        { type: "field", key: "contactFieldValue" },
        { type: "section", key: "storage" },
    ],
    appearance: {
        color: "#009EDB"
    },
    dependencies: {
        children: [
            "onFoundContact",
            "onNotFoundContact",
            "onErrorContact"
        ]
    },
    function: async ({ cognigy, config, childConfigs }: ISearchContactParams) => {
        const { api } = cognigy;
        const { contactField, contactFieldValue, oauthConnection, storeLocation, contextKey, inputKey } = config;

        try {
            const salesforceConnection = await authenticate(oauthConnection);

            // The field name is placed in the query as an identifier, so only allow API names.
            if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(String(contactField ?? ""))) {
                throw new Error(`Invalid Contact field "${contactField}". Use the field's API name, e.g. Email or Customer_Number__c.`);
            }

            // Escape single quotes to prevent SOQL injection.
            const escapedValue = contactFieldValue.replace(/\\/g, "\\\\").replace(/'/g, "\\'");

            // Step 1: Find the contact ID using the specified field
            // Note: LIMIT 1 is used here because only one record is ever stored (records[0]).
            // sobject.retrieve() is used in Step 2 to return all standard and custom fields
            // without requiring the "View All Data" permission that FIELDS(All) demands.
            // LIKE as in earlier versions, so values with % or _ wildcards (e.g. %@example.com) keep working
            const soql: string = `SELECT Id FROM Contact WHERE ${contactField} LIKE '${escapedValue}' ORDER BY CreatedDate DESC LIMIT 1`;
            const result = await salesforceConnection.query(soql);

            if (result.records.length === 0) {
                const onNotFoundChild = childConfigs.find(child => child.type === "onNotFoundContact");
                api.setNextNode(onNotFoundChild.id);

                // Clear the result, so a Contact from an earlier search isn't mistaken for this one
                if (storeLocation === "context") {
                    api.addToContext(contextKey, null, "simple");
                } else {
                    // @ts-ignore
                    api.addToInput(inputKey, null);
                }
            } else {
                // Step 2: Retrieve the full contact record by ID — returns all standard and custom fields
                const contactId = result.records[0].Id;
                const fullContact = await salesforceConnection.sobject("Contact").retrieve(contactId);

                const onFoundChild = childConfigs.find(child => child.type === "onFoundContact");
                api.setNextNode(onFoundChild.id);

                if (storeLocation === "context") {
                    api.addToContext(contextKey, fullContact, "simple");
                } else {
                    // @ts-ignore
                    api.addToInput(inputKey, fullContact);
                }
            }

        } catch (error) {
            let errorMessage: string;
            if (error instanceof Error) {
                const axiosResponseData = (error as any)?.response?.data;
                errorMessage = axiosResponseData
                    ? `${error.message} — ${JSON.stringify(axiosResponseData)}`
                    : error.message;
            } else {
                errorMessage = JSON.stringify(error);
            }
            api.log("error", `searchContact execution failed: ${errorMessage}`);

            const onErrorChild = childConfigs.find(child => child.type === "onErrorContact");
            if (onErrorChild) {
                api.setNextNode(onErrorChild.id);
            }

            if (storeLocation === "context") {
                api.addToContext(contextKey, errorMessage, "simple");
            } else {
                // @ts-ignore
                api.addToInput(inputKey, errorMessage);
            }
        }
    }
});

export const onFoundContact = createNodeDescriptor({
    type: "onFoundContact",
    parentType: "searchContact",
    defaultLabel: "On Found",
    constraints: {
        editable: false,
        deletable: false,
        creatable: false,
        movable: false,
        placement: {
            predecessor: {
                whitelist: []
            }
        }
    },
    appearance: {
        color: "#61d188",
        textColor: "white",
        variant: "mini",
        showIcon: false
    }
});

export const onNotFoundContact = createNodeDescriptor({
    type: "onNotFoundContact",
    parentType: "searchContact",
    defaultLabel: "On Not Found",
    constraints: {
        editable: false,
        deletable: false,
        creatable: false,
        movable: false,
        placement: {
            predecessor: {
                whitelist: []
            }
        }
    },
    appearance: {
        color: "#cf142b",
        textColor: "white",
        variant: "mini",
        showIcon: false
    }
});

export const onErrorContact = createNodeDescriptor({
    type: "onErrorContact",
    parentType: "searchContact",
    defaultLabel: "On Error",
    constraints: {
        editable: false,
        deletable: false,
        creatable: false,
        movable: false,
        placement: {
            predecessor: {
                whitelist: []
            }
        }
    },
    appearance: {
        color: "#cf142b",
        textColor: "white",
        variant: "mini",
        showIcon: false
    }
});
