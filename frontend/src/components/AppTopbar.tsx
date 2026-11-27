import { Search, Settings, LogOut, User } from "lucide-react";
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

export function AppTopbar() {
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
    <header className="h-16 border-b border-border bg-surface px-4 md:px-8 flex items-center justify-between z-10 shrink-0">
      <div className="relative w-full max-w-md">
        <Search className="absolute left-3 top-2.5 size-4 text-muted-foreground" />
        <input
          type="text"
          placeholder="Search academic records..."
          className="w-full pl-10 pr-4 py-2 bg-muted border-none rounded-full text-sm focus:ring-2 focus:ring-accent/20 outline-none"
        />
      </div>
      <div className="flex items-center gap-4 shrink-0">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={`Account menu for ${displayName}`}
              className="size-10 rounded-full bg-accent text-primary-foreground flex items-center justify-center font-medium text-sm cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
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
            <DropdownMenuItem
              onClick={() => navigate({ to: "/settings" })}
              className="cursor-pointer"
            >
              <Settings className="size-4" />
              <span>Settings</span>
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={() => navigate({ to: "/dashboard" })}
              className="cursor-pointer"
            >
              <User className="size-4" />
              <span>Dashboard</span>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onClick={handleLogout}
              className="cursor-pointer text-destructive focus:text-destructive"
            >
              <LogOut className="size-4" />
              <span>Logout</span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </header>
  );
}
