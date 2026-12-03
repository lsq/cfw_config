export type ParserType = 'js' | 'py';
export declare function setParser(type: ParserType): void;
export declare function linkToClash(links: string[], mode?: ClashOutputMode): ConvertResult;
export declare function tryDecodeBase64SubscriptionLinks(links: string[]): string[] | null;
export declare function clashToLink(yamlText: string): Promise<ConvertResult>;
export default function parseUri(uri: string): IProxyConfig | null;
export declare function generateUri(node: any): string;