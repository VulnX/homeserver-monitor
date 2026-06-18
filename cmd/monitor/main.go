package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"

	"golang.org/x/sys/unix"
)

// Structural mappings for our target output JSON schema
type Metrics struct {
	Timestamp     string             `json:"timestamp"`
	UptimeSeconds int64              `json:"uptime_seconds"`
	Load1Min      float64            `json:"load_1min"`
	Load5Min      float64            `json:"load_5min"`
	Load15Min     float64            `json:"load_15min"`
	CPUUtilPct    float64            `json:"cpu_util_pct"`
	RAMUtilPct    float64            `json:"ram_util_pct"`
	RAMUsedGB     float64            `json:"ram_used_gb"`
	RAMTotalGB    float64            `json:"ram_total_gb"`
	DiskUtilPct   float64            `json:"disk_util_pct"`
	DiskUsedGB    float64            `json:"disk_used_gb"`
	DiskTotalGB   float64            `json:"disk_total_gb"`
	CPUPowerWatts float64            `json:"cpu_power_watts"`
	NetworkIntf   string             `json:"network_interface"`
	NetworkRxBytes uint64            `json:"network_rx_bytes"`
	NetworkTxBytes uint64            `json:"network_tx_bytes"`
	CoreTemps     map[string]float64 `json:"core_temps_celsius"`
	DiskDrive     string             `json:"disk_drive"`
	DiskHealth    DiskSMARTStats     `json:"disk_health"`
}

type DiskSMARTStats struct {
	DiskTempCelsius         int64 `json:"temperature_celsius"`
	PowerOnHours            int64 `json:"power_on_hours"`
	ReallocatedSectorCount  int64 `json:"reallocated_sector_count"`
	ReallocatedEventCount   int64 `json:"reallocated_event_count"`
	CurrentPendingSector    int64 `json:"current_pending_sector"`
	OfflineUncorrectableSec int64 `json:"offline_uncorrectable"`
}

type CPUStats struct {
	User, Nice, System, Idle, IoWait, Irq, SoftIrq, Steal uint64
}

type SmartctlOutput struct {
	SmartAttributes struct {
		Table []struct {
			ID   int    `json:"id"`
			Name string `json:"name"`
			Raw  struct {
				Value  int64  `json:"value"`
				String string `json:"string"`
			} `json:"raw"`
		} `json:"table"`
	} `json:"ata_smart_attributes"`
}

func main() {
	metrics := Metrics{
		Timestamp: time.Now().Format(time.RFC3339),
		CoreTemps: make(map[string]float64),
	}

	setUptime(&metrics)
	setLoadAverages(&metrics)
	setMemInfo(&metrics)
	setDiskSpace("/", &metrics)
	setNetworkStats(&metrics)
	setCoreTemperatures(&metrics)
	setDeltaMetrics(&metrics)

	rootDevice := getRootBlockDevice()
	metrics.DiskDrive = rootDevice
	if rootDevice != "" {
		setSmartMetrics(rootDevice, &metrics)
	}

	jsonBytes, err := json.Marshal(metrics)
	if err != nil {
		logJSONError("serialization_failure", err.Error())
		return
	}
	fmt.Println(string(jsonBytes))
}

// Helper to truncate float64 variables to 2 decimal places precision
func round2(val float64) float64 {
	if math.IsNaN(val) || math.IsInf(val, 0) {
		return 0.0
	}
	return math.Round(val*100) / 100
}

func setUptime(m *Metrics) {
	data, err := os.ReadFile("/proc/uptime")
	if err == nil {
		fields := strings.Fields(string(data))
		if len(fields) > 0 {
			uptime, _ := strconv.ParseFloat(fields[0], 64)
			m.UptimeSeconds = int64(uptime)
		}
	}
}

func getRootBlockDevice() string {
	file, err := os.Open("/proc/mounts")
	if err != nil {
		return ""
	}
	defer file.Close()

	scanner := bufio.NewScanner(file)
	for scanner.Scan() {
		fields := strings.Fields(scanner.Text())
		if len(fields) >= 2 && fields[1] == "/" {
			devPath := fields[0]
			re := regexp.MustCompile(`p?\d+$`)
			cleanPath := re.ReplaceAllString(devPath, "")
			if _, err := os.Stat(cleanPath); err == nil {
				return cleanPath
			}
			return devPath
		}
	}
	return ""
}

func setLoadAverages(m *Metrics) {
	data, err := os.ReadFile("/proc/loadavg")
	if err == nil {
		fields := strings.Fields(string(data))
		if len(fields) >= 3 {
			l1, _ := strconv.ParseFloat(fields[0], 64)
			l5, _ := strconv.ParseFloat(fields[1], 64)
			l15, _ := strconv.ParseFloat(fields[2], 64)
			m.Load1Min = round2(l1)
			m.Load5Min = round2(l5)
			m.Load15Min = round2(l15)
		}
	}
}

func setMemInfo(m *Metrics) {
	file, err := os.Open("/proc/meminfo")
	if err != nil {
		return
	}
	defer file.Close()

	var total, available uint64
	scanner := bufio.NewScanner(file)
	for scanner.Scan() {
		fields := strings.Fields(scanner.Text())
		if len(fields) < 2 {
			continue
		}
		if fields[0] == "MemTotal:" {
			total, _ = strconv.ParseUint(fields[1], 10, 64)
		} else if fields[0] == "MemAvailable:" {
			available, _ = strconv.ParseUint(fields[1], 10, 64)
		}
	}
	if total > 0 {
		used := total - available
		m.RAMTotalGB = round2(float64(total) / 1024 / 1024)
		m.RAMUsedGB = round2(float64(used) / 1024 / 1024)
		m.RAMUtilPct = round2((float64(used) / float64(total)) * 100)
	}
}

func setDiskSpace(path string, m *Metrics) {
	var stat unix.Statfs_t
	if err := unix.Statfs(path, &stat); err == nil {
		// Calculate sizes based on block size
		totalBlocks := stat.Blocks
		freeBlocks := stat.Bfree     // Total free blocks (includes root reserved)
		availBlocks := stat.Bavail   // Blocks available to non-root users

		// 1. Total space is still the overall filesystem capacity
		total := totalBlocks * uint64(stat.Bsize)

		// 2. Used space is strictly total blocks minus all free blocks
		used := (totalBlocks - freeBlocks) * uint64(stat.Bsize)

		m.DiskTotalGB = round2(float64(total) / 1024 / 1024 / 1024)
		m.DiskUsedGB = round2(float64(used) / 1024 / 1024 / 1024)

		// 3. For utilization percentage, df standard typically computes it relative 
		// to the space actually usable by the user (Used / (Used + Available))
		usableSpace := used + (availBlocks * uint64(stat.Bsize))
		if usableSpace > 0 {
			m.DiskUtilPct = round2((float64(used) / float64(usableSpace)) * 100)
		} else {
			m.DiskUtilPct = 0.0
		}
	}
}

func setNetworkStats(m *Metrics) {
	file, err := os.Open("/proc/net/dev")
	if err != nil {
		return
	}
	defer file.Close()

	scanner := bufio.NewScanner(file)
	for scanner.Scan() {
		line := scanner.Text()
		if !strings.Contains(line, ":") {
			continue
		}
		parts := strings.Split(line, ":")
		iface := strings.TrimSpace(parts[0])

		// Ignore loopback, docker virtual bridges, and container veth pairs
		if iface == "lo" || strings.HasPrefix(iface, "br-") || strings.HasPrefix(iface, "docker") || strings.HasPrefix(iface, "veth") {
			continue
		}

		fields := strings.Fields(parts[1])
		if len(fields) >= 9 {
			rx, _ := strconv.ParseUint(fields[0], 10, 64)
			tx, _ := strconv.ParseUint(fields[8], 10, 64)

			// Skip interfaces that haven't moved any data (like your unplugged enp14s0)
			if rx == 0 && tx == 0 {
				continue
			}

			// Capture the first interface that is actively transferring data (e.g., wlp7s0)
			m.NetworkIntf = iface
			m.NetworkRxBytes = rx
			m.NetworkTxBytes = tx
			break
		}
	}
}

func setCoreTemperatures(m *Metrics) {
	matches, _ := filepath.Glob("/sys/class/hwmon/hwmon*/temp*_input")
	for idx, path := range matches {
		labelPath := strings.Replace(path, "_input", "_label", 1)
		labelBytes, err := os.ReadFile(labelPath)
		label := fmt.Sprintf("sensor_%d", idx)
		if err == nil {
			label = strings.ToLower(strings.ReplaceAll(strings.TrimSpace(string(labelBytes)), " ", "_"))
		}

		valBytes, err := os.ReadFile(path)
		if err == nil {
			milliDeg, _ := strconv.ParseFloat(strings.TrimSpace(string(valBytes)), 64)
			m.CoreTemps[label] = round2(milliDeg / 1000.0)
		}
	}
}

func setDeltaMetrics(m *Metrics) {
	cpu1, errCPU1 := getCPUStats()
	rapl1, errRAPL1 := getRAPLEnergy()

	time.Sleep(1 * time.Second)

	cpu2, errCPU2 := getCPUStats()
	rapl2, errRAPL2 := getRAPLEnergy()

	if errCPU1 == nil && errCPU2 == nil {
		idle1 := cpu1.Idle + cpu1.IoWait
		idle2 := cpu2.Idle + cpu2.IoWait
		total1 := cpu1.User + cpu1.Nice + cpu1.System + cpu1.Idle + cpu1.IoWait + cpu1.Irq + cpu1.SoftIrq + cpu1.Steal
		total2 := cpu2.User + cpu2.Nice + cpu2.System + cpu2.Idle + cpu2.IoWait + cpu2.Irq + cpu2.SoftIrq + cpu2.Steal

		deltaTotal := float64(total2 - total1)
		deltaIdle := float64(idle2 - idle1)
		if deltaTotal > 0 {
			m.CPUUtilPct = round2(((deltaTotal - deltaIdle) / deltaTotal) * 100)
		}
	}

	if errRAPL1 == nil && errRAPL2 == nil && rapl2 > rapl1 {
		m.CPUPowerWatts = round2(float64(rapl2-rapl1) / 1000000.0)
	}
}

func getCPUStats() (CPUStats, error) {
	file, err := os.Open("/proc/stat")
	if err != nil {
		return CPUStats{}, err
	}
	defer file.Close()

	scanner := bufio.NewScanner(file)
	for scanner.Scan() {
		fields := strings.Fields(scanner.Text())
		if len(fields) > 0 && fields[0] == "cpu" {
			var s CPUStats
			s.User, _ = strconv.ParseUint(fields[1], 10, 64)
			s.Nice, _ = strconv.ParseUint(fields[2], 10, 64)
			s.System, _ = strconv.ParseUint(fields[3], 10, 64)
			s.Idle, _ = strconv.ParseUint(fields[4], 10, 64)
			s.IoWait, _ = strconv.ParseUint(fields[5], 10, 64)
			s.Irq, _ = strconv.ParseUint(fields[6], 10, 64)
			s.SoftIrq, _ = strconv.ParseUint(fields[7], 10, 64)
			s.Steal, _ = strconv.ParseUint(fields[8], 10, 64)
			return s, nil
		}
	}
	return CPUStats{}, fmt.Errorf("not found")
}

func getRAPLEnergy() (uint64, error) {
	data, err := os.ReadFile("/sys/class/powercap/intel-rapl/intel-rapl:0/energy_uj")
	if err != nil {
		return 0, err
	}
	return strconv.ParseUint(strings.TrimSpace(string(data)), 10, 64)
}

func setSmartMetrics(device string, m *Metrics) {
	cmd := exec.Command("smartctl", "-a", "--json=c", device)
	out, _ := cmd.Output()
	if len(out) == 0 {
		return
	}

	var smartObj SmartctlOutput
	if err := json.Unmarshal(out, &smartObj); err != nil {
		return
	}

	parseRawString := func(s string) int64 {
		fields := strings.Fields(s)
		if len(fields) == 0 {
			return 0
		}
		clean := regexp.MustCompile(`[^\d]`).ReplaceAllString(fields[0], "")
		val, _ := strconv.ParseInt(clean, 10, 64)
		return val
	}

	for _, attr := range smartObj.SmartAttributes.Table {
		val := attr.Raw.Value
		if attr.Raw.String != "" {
			val = parseRawString(attr.Raw.String)
		}

		switch attr.ID {
		case 5:
			m.DiskHealth.ReallocatedSectorCount = val
		case 9:
			m.DiskHealth.PowerOnHours = val
		case 194:
			m.DiskHealth.DiskTempCelsius = val
		case 196:
			m.DiskHealth.ReallocatedEventCount = val
		case 197:
			m.DiskHealth.CurrentPendingSector = val
		case 198:
			m.DiskHealth.OfflineUncorrectableSec = val
		}
	}
}

func logJSONError(errType string, message string) {
	fmt.Printf(`{"timestamp":"%s","error":"%s","message":"%s"}`+"\n",
		time.Now().Format(time.RFC3339), errType, message)
}
