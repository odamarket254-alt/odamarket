import React from "react";
import { Toaster as Sonner, type ToasterProps } from "sonner";
import {
  CircleCheckIcon,
  InfoIcon,
  TriangleAlertIcon,
  OctagonXIcon,
  Loader2Icon,
} from "lucide-react";

const Toaster = ({ ...props }: ToasterProps) => {
  return (
    <Sonner
      theme="light"
      className="toaster group"
      closeButton
      visibleToasts={3}
      gap={10}
      icons={{
        success: (
          <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-emerald-700">
            <CircleCheckIcon className="size-4" />
          </span>
        ),
        info: (
          <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-orange-100 text-[#C65A28]">
            <InfoIcon className="size-4" />
          </span>
        ),
        warning: (
          <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-amber-100 text-amber-700">
            <TriangleAlertIcon className="size-4" />
          </span>
        ),
        error: (
          <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-rose-100 text-rose-700">
            <OctagonXIcon className="size-4" />
          </span>
        ),
        loading: (
          <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-orange-100 text-[#C65A28]">
            <Loader2Icon className="size-4 animate-spin" />
          </span>
        ),
      }}
      style={
        {
          "--normal-bg": "#FFFDF8",
          "--normal-text": "#3A2418",
          "--normal-border": "#E8DCC9",
          "--border-radius": "14px",
        } as React.CSSProperties
      }
      toastOptions={{
        classNames: {
          toast:
            "cn-toast !bg-[#FFFDF8] !text-[#3A2418] !border !border-[#E8DCC9] !shadow-lg !rounded-[14px] !px-4 !py-3.5 !text-[14px] !font-medium !max-w-[92vw] sm:!max-w-[420px]",
          title: "!text-[#3A2418] !font-semibold !leading-snug",
          description: "!text-[#5F5A54] !text-[13px]",
          success: "!border-l-4 !border-l-emerald-600",
          error: "!border-l-4 !border-l-rose-600",
          warning: "!border-l-4 !border-l-amber-500",
          info: "!border-l-4 !border-l-[#C65A28]",
          closeButton:
            "!bg-[#FAF5EC] !text-[#5F5A54] !border-[#E8DCC9] hover:!bg-[#E8DCC9] hover:!text-[#3A2418]",
        },
      }}
      {...props}
    />
  );
};

export { Toaster };
