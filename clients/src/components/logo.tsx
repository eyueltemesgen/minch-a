import Image from "next/image";

export function Logo({ size = 36, className }: { size?: number; className?: string }) {
  return (
    <Image
      src="/minch-logo.svg"
      alt="Minch AI logo"
      width={size}
      height={size}
      className={className}
      priority
    />
  );
}
