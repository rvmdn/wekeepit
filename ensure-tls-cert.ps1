param(
    [string]$PfxPath = (Join-Path $PSScriptRoot "wekeepit.pfx"),
    [string]$Passphrase = $(if ($env:SSL_PASSPHRASE) { $env:SSL_PASSPHRASE } else { "wekeepit123" }),
    [string]$Port = $(if ($env:PORT) { $env:PORT } else { "4321" })
)

$ErrorActionPreference = "Stop"

# Ambil semua IPv4 aktif non-loopback dan non-APIPA
$ips = @(
    Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
    Where-Object {
        $_.IPAddress -notlike "127.*" -and
        $_.IPAddress -notlike "169.254.*" -and
        $_.PrefixOrigin -ne "WellKnown"
    } |
    Select-Object -ExpandProperty IPAddress -Unique
)

$hostname = $env:COMPUTERNAME
$needsRegen = $false

if (-not (Test-Path $PfxPath)) {
    $needsRegen = $true
    Write-Host "[TLS] Sertifikat wekeepit.pfx belum ada - membuat baru..."
} else {
    try {
        $cert = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2($PfxPath, $Passphrase)
        $sanExt = $cert.Extensions | Where-Object { $_.Oid.Value -eq "2.5.29.17" } | Select-Object -First 1
        $sanText = if ($sanExt) { $sanExt.Format($false) } else { "" }

        if ($cert.NotAfter -lt (Get-Date).AddDays(7)) {
            $needsRegen = $true
            Write-Host "[TLS] Sertifikat wekeepit.pfx hampir kadaluarsa - memperbarui..."
        } else {
            foreach ($ip in $ips) {
                if ($sanText -notmatch [regex]::Escape($ip)) {
                    $needsRegen = $true
                    Write-Host "[TLS] IP berubah/baru terdeteksi ($ip) - memperbarui wekeepit.pfx..."
                    break
                }
            }
        }
        $cert.Dispose()
    } catch {
        $needsRegen = $true
        Write-Host "[TLS] Gagal membaca wekeepit.pfx ($($_.Exception.Message)) - membuat ulang..."
    }
}

if ($needsRegen) {
    $sanEntries = @("DNS=$hostname", "DNS=localhost", "IPAddress=127.0.0.1")
    foreach ($ip in $ips) {
        $sanEntries += "IPAddress=$ip"
    }
    $sanString = $sanEntries -join "&"

    $newCert = New-SelfSignedCertificate `
        -Subject "CN=$hostname" `
        -CertStoreLocation "Cert:\CurrentUser\My" `
        -KeyAlgorithm RSA `
        -KeyLength 2048 `
        -HashAlgorithm SHA256 `
        -NotAfter (Get-Date).AddYears(2) `
        -TextExtension @("2.5.29.17={text}$sanString")

    $secPass = ConvertTo-SecureString -String $Passphrase -Force -AsPlainText
    Export-PfxCertificate -Cert $newCert -FilePath $PfxPath -Password $secPass | Out-Null
    Remove-Item -Path $newCert.PSPath -Force
    Write-Host "[TLS] Sertifikat wekeepit.pfx berhasil diperbarui untuk IP: $($ips -join ', ')"
} else {
    Write-Host "[TLS] Sertifikat wekeepit.pfx sudah sesuai dengan IP saat ini ($($ips -join ', '))."
}

Write-Host ""
# Cek & update Dynamic DNS jika IP hostname di DNS server berbeda dengan IP saat ini
try {
    $isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
    $dnsOutput = & nslookup $hostname 2>$null | Out-String
    $dnsMatches = $false
    foreach ($ip in $ips) {
        if ($dnsOutput -match [regex]::Escape($ip)) {
            $dnsMatches = $true
            break
        }
    }

    if (-not $dnsMatches -and $ips.Count -gt 0) {
        Write-Host "[DNS] Record DNS untuk $hostname belum sesuai IP saat ini - mencoba update DNS..."
        Register-DnsClient -ErrorAction SilentlyContinue
        if ($isAdmin) {
            ipconfig /registerdns | Out-Null
        }
    }
} catch {
    # Abaikan error DNS agar server tetap bisa start
}

Write-Host "[LAN] Akses WeKeepIt dari perangkat lain di jaringan:"
foreach ($ip in $ips) {
    Write-Host "      -> https://${ip}:${Port}"
}
Write-Host "      -> https://${hostname}:${Port}"
