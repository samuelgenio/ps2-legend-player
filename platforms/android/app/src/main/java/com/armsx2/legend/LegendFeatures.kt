package com.armsx2.legend

/**
 * PS2 Legend: upstream ARMSX2 features this fork turns off. Each of them talks to a service run by
 * the ARMSX2 team (their report server, Discord application, remote-play lobby, release feed and
 * icon counter), which a fork should neither load nor send data to. The code stays in place, so
 * merging upstream changes keeps working; only the entry points check these flags.
 */
object LegendFeatures {
    /** "Report a problem", My reports and the after-crash prompt (reports.ps2ktxpak.net). */
    const val BUG_REPORTS = false

    /** Discord presence and Friends (ARMSX2's Discord application). */
    const val DISCORD = false

    /** Remote play hosting and viewing (ARMSX2's lobby server). */
    const val REMOTE_PLAY = false

    /** In-app release notes (ARMSX2's GitHub releases). */
    const val NEWS = false

    /** Download counter for memory-card icons (iconstats.ps2ktxpak.net). Icon downloads still work. */
    const val ICON_STATS = false

    /** The in-game Friends button only leads to Discord and remote play. */
    const val FRIENDS_MENU = DISCORD || REMOTE_PLAY

    /** This fork's source code, as the GPL requires the app to point to it. */
    const val SOURCE_URL = "https://github.com/samuelgenio/ps2-legend-player"

    /** Privacy policy. Google Play asks for it inside the app as well as on the store page. */
    const val PRIVACY_URL = "https://asconn.com.br/app/privacy_policy_ps2_legend_player.html"
}
