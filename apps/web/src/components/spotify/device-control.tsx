import {
  Button,
  Collection,
  Header,
  Menu,
  MenuItem,
  MenuSection,
  MenuTrigger,
  Popover,
  Separator,
} from "react-aria-components";
import { Check, ChevronDown, MonitorSpeaker } from "lucide-react";

import { SPOTIFY_APP_URL, SPOTIFY_WEB_PLAYER_URL } from "../../lib/open-spotify.js";
import { askForTabPlayer } from "../../state/spotify-tab.js";
import {
  chooseSpotifyDevice,
  openDevices,
  playsOn,
  refreshSpotifyDevices,
  TAB,
  usableDevices,
  useSpotifyDevices,
  whereSpotifyPlays,
} from "../../state/spotify-devices.js";
import type { SpotifyOpenDevice } from "../../lib/spotify-api.js";
import { cx, Truncate } from "../primitives.js";
import { MENU_ITEM, MENU_POPOVER } from "../timeline/effect-menu.js";

/**
 * Where Spotify will play, said before Play is pressed, and the choice when
 * there is more than one place.
 *
 * Opening it asks Spotify again: what is listed is about to be used, and it may
 * be from when the workspace was opened.
 *
 * Only a choice is ticked. Where Play goes without one says "Default", and
 * pressing it makes it the choice, which then holds when another device becomes
 * the active one.
 */
export function SpotifyDeviceControl({ isBare = false }: { isBare?: boolean }) {
  const state = useSpotifyDevices();
  const label = whereSpotifyPlays(state);
  const target = playsOn(state);
  const devices = openDevices(state);
  const usable = usableDevices({ devices });
  const { chosen, tab, tabTrouble } = state;
  const wanted = chosen ?? target;
  const isUnlisted =
    wanted !== null && state.list !== null && devices.every((each) => each.ref !== wanted.ref);

  return (
    <MenuTrigger onOpenChange={(isOpen) => isOpen && refreshSpotifyDevices(true)}>
      <Button
        aria-label={`${label}. Choose where Spotify plays`}
        className="rounded-control text-ink-muted hover:bg-surface-hover hover:text-ink flex h-7 min-w-0 shrink-0 items-center gap-1 px-1.5 text-label transition-colors"
      >
        <MonitorSpeaker size={14} aria-hidden="true" className="shrink-0" />
        {/* Without the words where there is no room, or where the song's own
            credit beside it names the device already. */}
        <span className={cx("max-w-44 min-w-0", isBare ? "hidden" : "hidden md:block")}>
          <Truncate>{label}</Truncate>
        </span>
        <ChevronDown size={12} aria-hidden="true" className="shrink-0" />
      </Button>
      <Popover placement="bottom end" className={cx(MENU_POPOVER, "max-w-72")}>
        <Menu
          aria-label="Where Spotify plays"
          className="outline-none"
          onAction={(key) => {
            if (key === "look") refreshSpotifyDevices(true);
            else if (key === "tab") askForTabPlayer();
          }}
        >
          <MenuSection
            selectionMode="single"
            disallowEmptySelection
            selectedKeys={chosen === null ? [] : [chosen.ref]}
          >
            <Header className="text-ink-subtle px-2 py-1 text-label">
              {state.failure ?? (devices.length === 0 ? `${label}.` : "Play Spotify on")}
            </Header>
            {isUnlisted && (
              <MenuItem id={wanted.ref} textValue={wanted.name} isDisabled className={MENU_ITEM}>
                <DeviceItem
                  name={wanted.name}
                  isChosen={chosen !== null}
                  isDefault={chosen === null}
                  note={
                    target === null
                      ? "Spotify is not open on it."
                      : "Spotify does not list it right now. Play still goes there."
                  }
                />
              </MenuItem>
            )}
            <Collection
              items={devices.map((device, index) => ({ device, id: device.ref ?? `none-${index}` }))}
            >
              {({ id, device }) => {
                const canPlay = usable.includes(device);
                return (
                  <MenuItem
                    id={id}
                    textValue={device.name}
                    isDisabled={!canPlay}
                    // Not `onSelectionChange`, which says nothing about a press
                    // on the one that is ticked already.
                    onAction={() => chooseSpotifyDevice(id)}
                    className={MENU_ITEM}
                  >
                    <DeviceItem
                      name={device.name}
                      isChosen={id === chosen?.ref}
                      isDefault={chosen === null && device.ref === target?.ref}
                      note={noteOn(device, canPlay, tab?.ref)}
                    />
                  </MenuItem>
                );
              }}
            </Collection>
          </MenuSection>
          <Separator className="bg-border-quiet my-1 h-px" />
          {tabTrouble !== null && (
            <MenuItem id="no-tab" textValue={tabTrouble} isDisabled className={MENU_ITEM}>
              <span className="min-w-0 flex-1 text-label">{tabTrouble}</span>
            </MenuItem>
          )}
          {state.mayAskForTab && (
            <MenuItem id="tab" textValue="Play in this tab" className={MENU_ITEM}>
              <span className="min-w-0 flex-1">
                Play in this tab
                <span className="text-ink-muted block text-label">
                  Without the Spotify app. Spotify asks you to allow it once.
                </span>
              </span>
            </MenuItem>
          )}
          {usable.length === 0 && (
            <>
              <MenuItem href={SPOTIFY_APP_URL} className={MENU_ITEM}>
                Open Spotify
              </MenuItem>
              <MenuItem
                href={SPOTIFY_WEB_PLAYER_URL}
                target="_blank"
                rel="noreferrer noopener"
                className={MENU_ITEM}
              >
                Open the web player
              </MenuItem>
            </>
          )}
          <MenuItem id="look" shouldCloseOnSelect={false} className={MENU_ITEM}>
            {state.isReading ? "Looking…" : "Look again"}
          </MenuItem>
        </Menu>
      </Popover>
    </MenuTrigger>
  );
}

/** Why it cannot be pressed, or that it is this tab. */
function noteOn(
  device: SpotifyOpenDevice,
  canPlay: boolean,
  tabRef: string | undefined,
): string | null {
  if (device.ref === tabRef) return "This tab. Closing it stops the music.";
  if (device.type === TAB) return "Another tab, or one that was closed. Press Play in it to play there.";
  return canPlay ? null : "Other apps cannot control it.";
}

function DeviceItem({
  name,
  isChosen,
  isDefault = false,
  note,
}: {
  name: string;
  isChosen: boolean;
  isDefault?: boolean;
  note: string | null;
}) {
  return (
    <>
      <span className="grid w-3.5 shrink-0 place-items-center" aria-hidden="true">
        {isChosen && <Check size={13} className="text-accent-text" />}
      </span>
      <span className="min-w-0 flex-1">
        <Truncate>{name}</Truncate>
        {note !== null && <span className="block text-label">{note}</span>}
      </span>
      {isDefault && <span className="text-ink-muted shrink-0 text-label">Default</span>}
    </>
  );
}
