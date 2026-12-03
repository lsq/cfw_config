/**
 * 将包含 IDN 的域名转换为 Punycode（每个标签独立转换）
 * 输入： example-测试.你好-hello.com
 * 输出： xn--example--6v8re75v.xn---hello-on9im40e.com
 */
export declare function punycodeDomain(domain: string): string;