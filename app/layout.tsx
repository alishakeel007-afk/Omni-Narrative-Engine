import type { Metadata } from "next";
import localFont from "next/font/local";
import "./globals.css";
import "./public.css";
import { AuthProvider } from "@/context/AuthContext";
import { Navbar } from "@/components/navbar";
import { ConfirmationProvider } from "@/components/ui/confirmation";

const body = localFont({
  src: "../public/fonts/Manrope.ttf",
  variable: "--font-body",
  display: "swap",
});

export const metadata: Metadata = {
  title: "OmniNarrative — Your creative director partner",
  description:
    "Your creative director partner, from first idea to final story. Explore stories, create characters and scenes, and bring it all together in one studio.",
  icons: {
    icon: "/omni-mark.png",
    shortcut: "/omni-mark.png",
    apple: "/omni-mark.png",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className={body.variable}>
      <body className="font-[var(--font-body)]">
        <AuthProvider>
          <ConfirmationProvider>
            <Navbar />
            <div className="relative">{children}</div>
          </ConfirmationProvider>
        </AuthProvider>
      </body>
    </html>
  );
}
