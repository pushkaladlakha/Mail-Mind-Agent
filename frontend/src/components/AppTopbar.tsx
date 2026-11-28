import { Search } from "lucide-react";
import { AccountMenu } from "./AccountMenu";

export function AppTopbar() {
  return (
    <header className="h-16 border-b border-border bg-surface px-4 md:px-8 flex items-center justify-between z-10 shrink-0">
      <div className="relative w-full max-w-md">
        <Search className="absolute left-3 top-2.5 size-4 text-muted-foreground" />
        <input
          type="text"
          placeholder="Search academic records..."
          className="w-full pl-10 pr-4 py-2 bg-muted border-none rounded-full text-sm focus:ring-2 focus:ring-accent/20 outline-none"
        />
      </div>
      <AccountMenu />
    </header>
  );
}
