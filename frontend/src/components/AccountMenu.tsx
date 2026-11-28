import { Settings, LogOut, User } from "lucide-react";
import { useNavigate } from "@tanstack/react-router";
import { useAuth } from "@/hooks/useAuth";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu";

import { cn } from "@/lib/utils";

export function AccountMenu({ compact = false }: { compact?: boolean }) {
  const navigate = useNavigate();
  const { user, logOut, profileName } = useAuth();

  const handleLogout = async () => {
    try {
      await logOut();
      navigate({ to: "/connect" });
    } catch (err) {
      console.error("Logout failed:", err);
    }
  };

  // Name typed in Settings, else the real name found over IMAP, else the email prefix.
  const displayName = profileName;
  const displayEmail = user?.email || "";
  const avatarInitial = displayName.trim().charAt(0).toUpperCase() || "?";

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`Account menu for ${displayName}`}
          className={cn(
            "account-menu-trigger grid shrink-0 cursor-pointer place-items-center rounded-full bg-primary text-sm font-medium text-primary-foreground focus-visible:ring-2 focus-visible:ring-ring",
            compact ? "size-8" : "size-10",
          )}
        >
          {avatarInitial}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuLabel className="font-normal">
          <div className="flex flex-col gap-1">
            <p className="text-sm font-medium text-foreground truncate">{displayName}</p>
            {displayEmail && (
              <p className="text-xs text-muted-foreground truncate">{displayEmail}</p>
            )}
          </div>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => navigate({ to: "/settings" })} className="cursor-pointer">
          <Settings className="size-4" />
          <span>Settings</span>
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => navigate({ to: "/dashboard" })}
          className="cursor-pointer"
        >
          <User className="size-4" />
          <span>Dashboard</span>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onSelect={handleLogout}
          className="cursor-pointer text-destructive focus:text-destructive"
        >
          <LogOut className="size-4" />
          <span>Logout</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
