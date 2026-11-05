import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "竞品视频采集工作流",
  description: "从第三方 TikTok Shop 数据平台采集、筛选并导出竞品视频到增长工作台。",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
